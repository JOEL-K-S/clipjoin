import {
  BufferTarget,
  MkvOutputFormat,
  Mp3OutputFormat,
  Mp4OutputFormat,
  OggOutputFormat,
  Output,
  StreamTarget,
  getFirstEncodableAudioCodec,
  type AudioCodec,
  type StreamTargetChunk,
} from 'mediabunny';
import {
  chooseAudioOnlySpec,
  runAudioOnlyExport,
  withAudioExtension,
  type AudioOnlySpec,
} from './engine/audioOnly';
import { analyzeCompatibility } from './probe';
import { hasAnyMixCaptions } from './captions';
import {
  assertClipDecodable,
  effectiveClipDuration,
  isAbortError,
  makeProgressEmitter,
  throwIfAborted,
} from './engine/common';
import { gainToTarget, measureClipLoudness } from './engine/loudness';
import { classifyExportError } from './engine/exportErrors';
import { runPacketCopy, type AudioReencodePlan } from './engine/packetCopy';
import {
  chooseMixPlan,
  clipGainLinear,
  clipsMatchExactSize,
  hasCustomAudioGain,
  preflightMix,
  usesInbandHeaders,
} from './engine/preflight';
import { runWebCodecsReencode } from './engine/reencode';
import type {
  ClipMetadata,
  MixMode,
  TelemetryCallback,
  MixProgress,
  MixResult,
  MixSegment,
  OutputContainer,
  AudioFormat,
  QualityPreset,
  TargetFps,
  TargetResolution,
  UsedMode,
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
  /** Even out loudness between clips (needs audio re-encoding). */
  matchLoudness?: boolean;
  /** Fade to black and silence at every join, in seconds (0 = off). Forces a re-encode. */
  fadeSec?: number;
  /** Allow in-band H.264 headers (avc3) so clips with different SPS/PPS stay lossless. */
  inbandHeaders?: boolean;
  /** Embed clip captions as a soft WebVTT subtitle track when present (default true). */
  embedCaptions?: boolean;
  /**
   * Easy-mode format guarantee: output must be exactly this size. Auto
   * re-encodes (contain-fit on black) unless every clip already matches.
   */
  exactResolution?: { width: number; height: number };
  /**
   * Export only the sound: one re-encoded audio track (MP3 by default, or
   * M4A — .ogg where AAC encoding is unavailable). Container/resolution/
   * fps/captions and the exact-size guarantee don't apply; trims, gains
   * and loudness do.
   */
  audioOnly?: boolean;
  /** Audio-only format when audioOnly is set. Default MP3. */
  audioFormat?: AudioFormat;
  writableStream?: FileSystemWritableFileStream | null;
  /**
   * Decoder acceleration for re-encode. 'prefer-software' is the retry path
   * after a hardware decoder failure (issue #21, Safari); when output is
   * buffered in memory the mixer retries with it automatically.
   */
  decoderAccel?: 'no-preference' | 'prefer-software';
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
    matchLoudness = false,
    fadeSec = 0,
    inbandHeaders = false,
    embedCaptions = true,
    exactResolution,
    audioOnly = false,
    audioFormat = 'mp3',
    writableStream,
    decoderAccel = 'no-preference',
    signal,
    onProgress,
    onTelemetry,
  } = options;

  if (clips.length === 0) {
    throw new Error('Please add a video first.');
  }

  const startMs = performance.now();
  const totalDuration = Math.max(
    0.05,
    clips.reduce((sum, c) => sum + effectiveClipDuration(c), 0),
  );
  let bytesWritten = 0;

  let useMode: UsedMode;
  let gains: number[] | undefined;
  let audioPlan: AudioReencodePlan | undefined;
  let audioSpec: AudioOnlySpec | undefined;
  let inband = false;
  const hasEmbeddedCaptions = !audioOnly && embedCaptions && hasAnyMixCaptions(clips);
  const compat = analyzeCompatibility(clips);
  const refClip = clips[compat.referenceIndex] ?? clips[0];
  const emitProgress = makeProgressEmitter(startMs, totalDuration, () => bytesWritten, onProgress);
  try {
    const audioGain = hasCustomAudioGain(clips);
    const planOpts = {
      matchLoudness,
      fadeSec,
      inbandHeaders,
      audioGain,
      audioOnly,
      exactResolution:
        exactResolution && !audioOnly
          ? {
              ...exactResolution,
              allClipsMatch: clipsMatchExactSize(clips, exactResolution.width, exactResolution.height),
            }
          : undefined,
    };
    const preflightError = preflightMix(clips, mode, compat, planOpts);
    if (preflightError) throw new Error(preflightError);
    useMode = chooseMixPlan(mode, compat, planOpts);
    inband = !audioOnly && usesInbandHeaders(mode, compat, planOpts);

    emitProgress('preparing', 0, 'Initializing output container…', 0);

    if (audioOnly) {
      // Codec choice decides the container (.mp3 vs .m4a vs .ogg), so
      // settle it before the output format is created below.
      audioSpec = await chooseAudioOnlySpec(clips, audioFormat);
    }

    if (matchLoudness && useMode !== 'copy') {
      emitProgress('preparing', 0, 'Measuring audio levels…', 0);
      // Measure each clip as it will be mixed: the export uses the reference's channel
      // count (re-encode) or the first audio clip's (audio-only plan).
      const audioRef = refClip.hasAudio ? refClip : clips.find((c) => c.hasAudio);
      const outChannels =
        audioSpec?.channels ??
        ((useMode === 'audio' ? audioRef?.channels : refClip.channels) || 2);
      gains = await computeLoudnessGains(clips, compat.referenceIndex, signal, onTelemetry, outChannels);
    }
    if (audioGain && useMode !== 'copy') {
      const manual = clips.map((c) => clipGainLinear(c));
      gains = gains ? gains.map((g, idx) => g * manual[idx]) : manual;
    }
    audioPlan = useMode === 'audio' ? await buildAudioPlan(clips, refClip, gains) : undefined;
    if (useMode === 'audio' && !audioPlan) useMode = 'copy'; // nothing to re-encode

    onTelemetry?.({
      event: 'export_plan_selected',
      timings: {
        totalDurationSec: Number(totalDuration.toFixed(2)),
        clipCount: clips.length,
      },
      context: {
        requestedMode: mode,
        usedMode: useMode,
        container,
        inbandHeaders: inband,
        inbandVideoOk: compat.inbandVideoOk,
        matchLoudness,
        audioGain,
        fadeSec: mode === 'copy' ? 0 : fadeSec,
        streamedToDisk: Boolean(writableStream),
        audioReencode: audioPlan ? audioPlan.codec : null,
        audioOnly,
        audioOnlyCodec: audioSpec ? audioSpec.codec : null,
        targetResolution,
        targetFps,
        quality,
        exactResolution:
          exactResolution && !audioOnly
            ? `${exactResolution.width}x${exactResolution.height}`
            : null,
      },
    });
  } catch (err) {
    // Nothing has been written yet: release the file so it isn't left open and locked.
    if (writableStream && !writableStream.locked) {
      try {
        await writableStream.abort();
      } catch {
        // already closed
      }
    }
    throw err;
  }

  // A hardware decoder can die mid-export (issue #21, Safari). When the
  // output is buffered in memory we can simply start over with the software
  // decoder; a streamed-to-disk file is already partially written, so that
  // retry is offered to the user instead (fresh save place, same edits).
  const maxAttempts =
    !writableStream && useMode === 'reencode' && decoderAccel !== 'prefer-software' ? 2 : 1;
  let attemptAccel = decoderAccel;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      bytesWritten = 0;
      attemptAccel = 'prefer-software';
      emitProgress('preparing', 0, 'Decoder stopped — retrying with the software decoder…', 0);
    }
    const target = writableStream
      ? new StreamTarget(writableStream as unknown as WritableStream<StreamTargetChunk>, {
          chunked: true,
          chunkSize: 16 * 1024 * 1024,
        })
      : new BufferTarget();

    target.on('write', ({ end }) => {
      if (end > bytesWritten) bytesWritten = end;
    });

    const format = audioSpec
      ? audioSpec.codec === 'mp3'
        ? // Xing header needs a seek back to the start: buffered output
          // only; streamed-to-disk stays append-only.
          new Mp3OutputFormat({ xingHeader: !writableStream })
        : audioSpec.codec === 'opus'
          ? new OggOutputFormat()
          : new Mp4OutputFormat({ fastStart: writableStream ? false : 'in-memory' })
      : container === 'mkv'
        ? new MkvOutputFormat()
        : new Mp4OutputFormat({ fastStart: writableStream ? false : 'in-memory' });
    // The suggested name may carry a video extension; the audio file gets its own.
    const outputFileName = audioSpec
      ? withAudioExtension(suggestedFileName, audioSpec.extension)
      : suggestedFileName;

    const output = new Output({ format, target });
    if (audioSpec) {
      // ID3 title (MP3) / title tag (M4A) from the file name, for players
      // that show tags instead of file names.
      const title = outputFileName.replace(/\.[^.]+$/, '');
      if (title) output.setMetadataTags({ title });
    }
    let segments: MixSegment[] = [];

    try {
      if (useMode === 'audio-only' && audioSpec) {
        segments = await runAudioOnlyExport(
          clips,
          output,
          audioSpec,
          totalDuration,
          signal,
          (pct, stage, processedSec) => emitProgress('reencoding', pct, stage, processedSec),
          gains,
          mode === 'copy' ? 0 : fadeSec,
          onTelemetry,
        );
      } else if (useMode === 'copy' || useMode === 'audio') {
        onTelemetry?.({
          event: 'packet_copy_start',
          timings: { totalDurationSec: Number(totalDuration.toFixed(2)), clipCount: clips.length },
          context: {
            refClipName: refClip?.name ?? null,
            videoCodec: refClip?.videoCodecString ?? refClip?.videoCodec ?? null,
            audioCodec: refClip?.audioCodecString ?? refClip?.audioCodec ?? null,
            container,
            audioReencode: audioPlan ? audioPlan.codec : null,
            inbandHeaders: inband,
          },
        });
        segments = await runPacketCopy(
          clips,
          compat.referenceIndex,
          output,
          totalDuration,
          signal,
          (pct, stage, processedSec) => emitProgress('copying', pct, stage, processedSec),
          audioPlan,
          inband ? { container } : undefined,
          onTelemetry,
          embedCaptions,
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
          attemptAccel,
          onTelemetry,
          gains,
          mode === 'copy' ? 0 : fadeSec,
          embedCaptions,
        );
      }

      throwIfAborted(signal);
      emitProgress('finalizing', 99, 'Writing final index & closing file…', totalDuration);
      const finalizeStartMs = performance.now();
      await output.finalize();
      const finalizeMs = Math.round(performance.now() - finalizeStartMs);

      // StreamTarget closes writableStream's writer internally during output.finalize().
      // Only close manually if the stream was never locked by StreamTarget.
      if (writableStream && !writableStream.locked) {
        await writableStream.close();
      }

      const elapsedSec = (performance.now() - startMs) / 1000;
      onTelemetry?.({
        event: 'export_finalize_done',
        timings: {
          finalizeMs,
          elapsedSec: Number(elapsedSec.toFixed(2)),
          bytesWritten,
        },
        context: {
          usedMode: useMode,
          container,
          inbandHeaders: inband,
          streamedToDisk: Boolean(writableStream),
          segmentCount: segments.length,
        },
      });
      emitProgress('done', 100, `Done in ${elapsedSec.toFixed(1)}s`, totalDuration);

      if (target instanceof BufferTarget) {
        const mimeType =
          audioSpec?.mimeType ?? (container === 'mkv' ? 'video/x-matroska' : 'video/mp4');
        const blob = new Blob([target.buffer!], { type: mimeType });
        return {
          usedMode: useMode,
          fileName: outputFileName,
          bytesWritten: blob.size,
          elapsedSec,
          blob,
          streamedToDisk: false,
          segments,
          inbandHeaders: inband,
          hasEmbeddedCaptions,
        };
      }

      return {
        usedMode: useMode,
        fileName: outputFileName,
        bytesWritten,
        elapsedSec,
        streamedToDisk: true,
        segments,
        inbandHeaders: inband,
        hasEmbeddedCaptions,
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
      if (attempt + 1 < maxAttempts && classifyExportError(err).kind === 'decoder') {
        onTelemetry?.({
          event: 'decoder_sw_fallback',
          level: 'warn',
          error: err,
          context: {
            scope: 'mixVideos',
            videoCodec: refClip?.videoCodecString ?? refClip?.videoCodec ?? null,
            audioCodec: refClip?.audioCodecString ?? refClip?.audioCodec ?? null,
          },
        });
        continue;
      }
      throw err;
    }
  }
  // Unreachable: the loop either returns a result or throws.
  throw new Error('Export failed.');
}

/** Gain per clip that brings each one to the reference clip's loudness (or the median). */
async function computeLoudnessGains(
  clips: ClipMetadata[],
  refIndex: number,
  signal: AbortSignal | undefined,
  onTelemetry: TelemetryCallback | undefined,
  outputChannels: number,
): Promise<number[]> {
  const loudness: Array<number | null> = [];
  for (const clip of clips) {
    throwIfAborted(signal);
    try {
      loudness.push(await measureClipLoudness(clip, signal, outputChannels));
    } catch (err) {
      if (isAbortError(err)) throw err;
      loudness.push(null); // can't measure: leave this clip as it is
    }
  }
  const measured = loudness.filter((v): v is number => v !== null).sort((a, b) => a - b);
  const target = loudness[refIndex] ?? (measured.length ? measured[Math.floor(measured.length / 2)] : null);
  const gains = loudness.map((l) => gainToTarget(l, target));
  onTelemetry?.({
    event: 'loudness_measured',
    context: {
      targetLufs: target === null ? null : Number(target.toFixed(1)),
      clipLufs: loudness.map((l) => (l === null ? null : Number(l.toFixed(1)))).join(','),
      gainsDb: gains.map((g) => (20 * Math.log10(g)).toFixed(1)).join(','),
    },
  });
  return gains;
}

async function buildAudioPlan(
  clips: ClipMetadata[],
  refClip: ClipMetadata,
  gains: number[] | undefined,
): Promise<AudioReencodePlan | undefined> {
  const source = refClip.hasAudio ? refClip : clips.find((c) => c.hasAudio);
  if (!source) return undefined; // no audio anywhere: plain copy of video only
  const sampleRate = source.sampleRate || 48000;
  const channels = source.channels || 2;
  const preferred: AudioCodec[] = source.audioCodec === 'opus' ? ['opus', 'aac'] : ['aac', 'opus'];
  const codec = await getFirstEncodableAudioCodec(preferred, { numberOfChannels: channels, sampleRate });
  if (!codec) {
    throw new Error(
      `This browser can't encode audio (${preferred.join('/').toUpperCase()}, ${sampleRate} Hz, ${channels} ch). Try Re-encode mode or another browser.`,
    );
  }
  return {
    codec,
    sampleRate,
    channels,
    bitrate: channels > 2 ? 384_000 : 192_000,
    gains: gains ?? clips.map(() => 1),
  };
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
