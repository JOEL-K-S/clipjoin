import {
  BufferTarget,
  MkvOutputFormat,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  type StreamTargetChunk,
} from 'mediabunny';
import { analyzeCompatibility } from './probe';
import {
  assertClipDecodable,
  effectiveClipDuration,
  isAbortError,
  makeProgressEmitter,
  throwIfAborted,
} from './engine/common';
import { runPacketCopy } from './engine/packetCopy';
import { preflightMix } from './engine/preflight';
import { runWebCodecsReencode } from './engine/reencode';
import type {
  ClipMetadata,
  MixMode,
  TelemetryCallback,
  MixProgress,
  MixResult,
  MixSegment,
  OutputContainer,
  QualityPreset,
  TargetFps,
  TargetResolution,
} from './types';

export type { TelemetryCallback, TelemetryPayload } from './types';

export interface MixOptions {
  clips: ClipMetadata[];
  mode: MixMode;
  container: OutputContainer;
  targetResolution: TargetResolution;
  targetFps: TargetFps;
  quality: QualityPreset;
  suggestedFileName: string;
  writableStream?: FileSystemWritableFileStream | null;
  signal?: AbortSignal;
  onProgress?: (progress: MixProgress) => void;
  onTelemetry?: TelemetryCallback;
}

export interface NormalizeClipOptions {
  clip: ClipMetadata;
  reference: ClipMetadata;
  container: OutputContainer;
  quality: QualityPreset;
  signal?: AbortSignal;
  onProgress?: (progress: MixProgress) => void;
  onTelemetry?: TelemetryCallback;
}

export async function mixVideos(options: MixOptions): Promise<MixResult> {
  const {
    clips,
    mode,
    container,
    targetResolution,
    targetFps,
    quality,
    suggestedFileName,
    writableStream,
    signal,
    onProgress,
    onTelemetry,
  } = options;

  if (clips.length < 2) {
    throw new Error('Please add at least 2 videos to mix.');
  }

  const startMs = performance.now();
  const totalDuration = Math.max(
    0.05,
    clips.reduce((sum, c) => sum + effectiveClipDuration(c), 0),
  );
  let bytesWritten = 0;

  const compat = analyzeCompatibility(clips);
  const preflightError = preflightMix(clips, mode, compat);
  if (preflightError) throw new Error(preflightError);
  const useMode: 'copy' | 'reencode' =
    mode === 'copy'
      ? 'copy'
      : mode === 'reencode'
        ? 'reencode'
        : compat.canPacketCopy
          ? 'copy'
          : 'reencode';

  const emitProgress = makeProgressEmitter(startMs, totalDuration, () => bytesWritten, onProgress);
  emitProgress('preparing', 0, 'Initializing output container…', 0);

  const target = writableStream
    ? new StreamTarget(writableStream as unknown as WritableStream<StreamTargetChunk>, {
        chunked: true,
        chunkSize: 16 * 1024 * 1024,
      })
    : new BufferTarget();

  target.on('write', ({ end }) => {
    if (end > bytesWritten) bytesWritten = end;
  });

  const format =
    container === 'mkv'
      ? new MkvOutputFormat()
      : new Mp4OutputFormat({ fastStart: writableStream ? false : 'in-memory' });

  const output = new Output({ format, target });
  let segments: MixSegment[] = [];

  try {
    if (useMode === 'copy') {
      const refClip = clips[compat.referenceIndex] ?? clips[0];
      onTelemetry?.({
        event: 'packet_copy_start',
        timings: { totalDurationSec: Number(totalDuration.toFixed(2)), clipCount: clips.length },
        context: {
          refClipName: refClip?.name ?? null,
          videoCodec: refClip?.videoCodecString ?? refClip?.videoCodec ?? null,
          audioCodec: refClip?.audioCodecString ?? refClip?.audioCodec ?? null,
          container,
        },
      });
      segments = await runPacketCopy(
        clips,
        compat.referenceIndex,
        output,
        totalDuration,
        signal,
        (pct, stage, processedSec) => emitProgress('copying', pct, stage, processedSec),
      );
    } else {
      segments = await runWebCodecsReencode(
        clips,
        clips[compat.referenceIndex] ?? clips[0],
        targetResolution,
        targetFps,
        quality,
        container,
        output,
        totalDuration,
        signal,
        (pct, stage, processedSec) => emitProgress('reencoding', pct, stage, processedSec),
        'no-preference',
        onTelemetry,
      );
    }

    throwIfAborted(signal);
    emitProgress('finalizing', 99, 'Writing final index & closing file…', totalDuration);
    await output.finalize();

    // StreamTarget closes writableStream's writer internally during output.finalize().
    // Only close manually if the stream was never locked by StreamTarget.
    if (writableStream && !writableStream.locked) {
      await writableStream.close();
    }

    const elapsedSec = (performance.now() - startMs) / 1000;
    emitProgress('done', 100, `Done in ${elapsedSec.toFixed(1)}s`, totalDuration);

    if (target instanceof BufferTarget) {
      const mimeType = container === 'mkv' ? 'video/x-matroska' : 'video/mp4';
      const blob = new Blob([target.buffer!], { type: mimeType });
      return {
        usedMode: useMode,
        fileName: suggestedFileName,
        bytesWritten: blob.size,
        elapsedSec,
        blob,
        streamedToDisk: false,
        segments,
      };
    }

    return {
      usedMode: useMode,
      fileName: suggestedFileName,
      bytesWritten,
      elapsedSec,
      streamedToDisk: true,
      segments,
    };
  } catch (err) {
    try {
      if (output.state === 'started' || output.state === 'pending') {
        await output.cancel();
      }
    } catch {
      // Ignore cleanup errors during cancel
    }
    if (writableStream && !writableStream.locked) {
      try {
        await writableStream.abort();
      } catch {
        // Ignore stream abort errors
      }
    }
    throw err;
  }
}

export async function normalizeClipToReference(options: NormalizeClipOptions): Promise<Blob> {
  const { clip, reference, container, quality, signal, onProgress, onTelemetry } = options;
  assertClipDecodable(clip);

  const attempts: Array<'no-preference' | 'prefer-software'> = ['no-preference', 'prefer-software'];
  let lastError: unknown;

  for (let attemptIdx = 0; attemptIdx < attempts.length; attemptIdx++) {
    const decoderAccel = attempts[attemptIdx];
    const startMs = performance.now();
    const totalDuration = effectiveClipDuration(clip);
    let bytesWritten = 0;

    const emitProgress = makeProgressEmitter(startMs, totalDuration, () => bytesWritten, onProgress);
    emitProgress(
      'preparing',
      0,
      attemptIdx === 0
        ? `Normalizing ${clip.name} to match ${reference.name}…`
        : `Retrying ${clip.name} with software decoder…`,
      0,
    );

    const target = new BufferTarget();
    target.on('write', ({ end }) => {
      if (end > bytesWritten) bytesWritten = end;
    });

    const format =
      container === 'mkv' ? new MkvOutputFormat() : new Mp4OutputFormat({ fastStart: 'in-memory' });
    const output = new Output({ format, target });

    try {
      await runWebCodecsReencode(
        [clip],
        reference,
        'auto',
        'match',
        quality,
        container,
        output,
        totalDuration,
        signal,
        (pct, stage, processedSec) => emitProgress('reencoding', pct, stage, processedSec),
        decoderAccel,
        onTelemetry,
      );
      throwIfAborted(signal);
      emitProgress('finalizing', 99, 'Finalizing normalized clip…', totalDuration);
      await output.finalize();

      const elapsedSec = (performance.now() - startMs) / 1000;
      emitProgress('done', 100, `Normalized in ${elapsedSec.toFixed(1)}s`, totalDuration);
      const mimeType = container === 'mkv' ? 'video/x-matroska' : 'video/mp4';
      return new Blob([target.buffer!], { type: mimeType });
    } catch (err) {
      try {
        if (output.state === 'started' || output.state === 'pending') {
          await output.cancel();
        }
      } catch {
        // Ignore cleanup error
      }
      if (isAbortError(err)) throw err;
      lastError = err;
      if (attemptIdx === 0) {
        onTelemetry?.({
          event: 'decoder_sw_fallback',
          level: 'warn',
          error: err,
          context: {
            scope: 'normalizeClipToReference',
            clipName: clip.name,
            videoCodec: clip.videoCodecString ?? clip.videoCodec,
            audioCodec: clip.audioCodecString ?? clip.audioCodec,
          },
        });
      }
      // Retry with software decoder on first attempt failure
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

