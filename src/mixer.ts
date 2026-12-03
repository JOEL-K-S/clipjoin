import {
  ALL_FORMATS,
  AudioSample,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  BufferTarget,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MkvOutputFormat,
  Mp4OutputFormat,
  Output,
  QUALITY_HIGH,
  QUALITY_LOW,
  QUALITY_MEDIUM,
  StreamTarget,
  VideoSample,
  VideoSampleSink,
  VideoSampleSource,
  getFirstEncodableAudioCodec,
  type AudioCodec,
  type Quality,
  type StreamTargetChunk,
  type VideoCodec,
} from 'mediabunny';
import { selectBestVideoCodec } from './gpu';
import { analyzeCompatibility } from './probe';
import type {
  ClipMetadata,
  MixMode,
  MixProgress,
  MixResult,
  OutputContainer,
  QualityPreset,
  TargetFps,
  TargetResolution,
} from './types';

export interface TelemetryPayload {
  event: string;
  level?: 'info' | 'warn' | 'error';
  timings?: Record<string, number | string | boolean | null>;
  context?: Record<string, unknown>;
  error?: unknown;
}

export type TelemetryCallback = (payload: TelemetryPayload) => void;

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

function makeEven(n: number): number {
  const rounded = Math.round(n);
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

function resolveQuality(preset: QualityPreset): Quality {
  if (preset === 'compact') return QUALITY_LOW;
  if (preset === 'balanced') return QUALITY_MEDIUM;
  return QUALITY_HIGH;
}

function resolveTargetResolution(
  ref: ClipMetadata,
  targetResolution: TargetResolution,
): { width: number; height: number } {
  if (targetResolution === '1080p') return { width: 1920, height: 1080 };
  if (targetResolution === '720p') return { width: 1280, height: 720 };
  if (targetResolution === '4k') return { width: 3840, height: 2160 };
  return {
    width: makeEven(ref.width || 1920),
    height: makeEven(ref.height || 1080),
  };
}

function resolveTargetFps(ref: ClipMetadata, targetFps: TargetFps): number | null {
  if (targetFps === 'vfr') return null;
  if (targetFps === '24') return 24;
  if (targetFps === '30') return 30;
  if (targetFps === '60') return 60;
  if (ref.fps && Number.isFinite(ref.fps) && ref.fps > 1) {
    return Math.round(Math.min(120, Math.max(15, ref.fps)) * 100) / 100;
  }
  return 30;
}

async function resolveMatchingFullCodecString(
  selectedCodec: VideoCodec,
  refVideoCodec: VideoCodec | null,
  refCodecString: string | null,
  width: number,
  height: number,
  framerate: number,
  preferHardware: boolean,
): Promise<string | undefined> {
  if (selectedCodec !== refVideoCodec || !refCodecString || typeof VideoEncoder === 'undefined') {
    return undefined;
  }

  const candidates = [refCodecString];
  if (selectedCodec === 'avc') {
    const match = refCodecString.match(/^avc1\.([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    if (match) {
      const profileHex = match[1].toLowerCase();
      const levelHex = match[3].toLowerCase();
      const cleanVariant = `avc1.${profileHex}00${levelHex}`;
      if (!candidates.includes(cleanVariant)) candidates.push(cleanVariant);
    }
  }

  for (const codec of candidates) {
    try {
      const res = await VideoEncoder.isConfigSupported({
        codec,
        width: makeEven(width),
        height: makeEven(height),
        bitrate: 4_000_000,
        framerate,
        hardwareAcceleration: preferHardware ? 'prefer-hardware' : 'no-preference',
      });
      if (res.supported) return codec;
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

function effectiveClipDuration(clip: ClipMetadata): number {
  const start = Math.max(0, clip.trimStart || 0);
  const end = Math.min(clip.durationSec, clip.trimEnd > 0 ? clip.trimEnd : clip.durationSec);
  return Math.max(0.05, end - start);
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Mixing cancelled by user.', 'AbortError');
  }
}

/**
 * Pure-TypeScript worker-safe PCM audio resampler and channel mixer (f32 interleaved).
 */
function resampleAudioSample(
  sample: AudioSample,
  targetSampleRate: number,
  targetChannels: number,
  timestamp: number,
): AudioSample {
  const srcRate = sample.sampleRate;
  const srcChannels = sample.numberOfChannels;
  const srcFrames = sample.numberOfFrames;
  const srcBytes = sample.allocationSize({ planeIndex: 0, format: 'f32' });
  const srcBuffer = new Float32Array(srcBytes / 4);
  sample.copyTo(srcBuffer, { planeIndex: 0, format: 'f32' });

  const dstFrames = Math.max(1, Math.round((srcFrames / srcRate) * targetSampleRate));
  const dstBuffer = new Float32Array(dstFrames * targetChannels);
  const ratio = srcFrames / dstFrames;

  for (let i = 0; i < dstFrames; i++) {
    const srcPos = i * ratio;
    const idx0 = Math.min(srcFrames - 1, Math.floor(srcPos));
    const idx1 = Math.min(srcFrames - 1, idx0 + 1);
    const frac = srcPos - idx0;

    for (let ch = 0; ch < targetChannels; ch++) {
      let s0: number;
      let s1: number;
      if (srcChannels === 1) {
        s0 = srcBuffer[idx0];
        s1 = srcBuffer[idx1];
      } else if (targetChannels === 1) {
        let sum0 = 0;
        let sum1 = 0;
        for (let sc = 0; sc < srcChannels; sc++) {
          sum0 += srcBuffer[idx0 * srcChannels + sc];
          sum1 += srcBuffer[idx1 * srcChannels + sc];
        }
        s0 = sum0 / srcChannels;
        s1 = sum1 / srcChannels;
      } else {
        const sc = Math.min(ch, srcChannels - 1);
        s0 = srcBuffer[idx0 * srcChannels + sc];
        s1 = srcBuffer[idx1 * srcChannels + sc];
      }
      dstBuffer[i * targetChannels + ch] = s0 + (s1 - s0) * frac;
    }
  }

  return new AudioSample({
    data: dstBuffer,
    format: 'f32',
    numberOfChannels: targetChannels,
    sampleRate: targetSampleRate,
    timestamp,
  });
}

function createSilentSamples(
  durationSec: number,
  startTimestamp: number,
  sampleRate: number,
  channels: number,
): AudioSample[] {
  const chunkSec = 0.5;
  const samples: AudioSample[] = [];
  let offset = 0;
  while (offset < durationSec - 0.001) {
    const curDur = Math.min(chunkSec, durationSec - offset);
    const frameCount = Math.max(1, Math.round(curDur * sampleRate));
    const data = new Float32Array(frameCount * channels);
    samples.push(
      new AudioSample({
        data,
        format: 'f32',
        numberOfChannels: channels,
        sampleRate,
        timestamp: startTimestamp + offset,
      }),
    );
    offset += curDur;
  }
  return samples;
}

function makeProgressEmitter(
  startMs: number,
  totalDuration: number,
  getBytesWritten: () => number,
  onProgress?: (progress: MixProgress) => void,
) {
  return (phase: MixProgress['phase'], percent: number, stage: string, processedSec: number) => {
    const elapsedSec = (performance.now() - startMs) / 1000;
    const speedMultiplier = elapsedSec > 0.25 && processedSec > 0 ? processedSec / elapsedSec : null;
    const remainingSec =
      speedMultiplier && speedMultiplier > 0
        ? Math.max(0, (totalDuration - processedSec) / speedMultiplier)
        : null;
    onProgress?.({
      phase,
      percent: Math.max(0, Math.min(100, percent)),
      stage,
      elapsedSec,
      etaSec: remainingSec,
      speedMultiplier,
      bytesWritten: getBytesWritten(),
    });
  };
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
      await runPacketCopy(
        clips,
        compat.referenceIndex,
        output,
        totalDuration,
        signal,
        (pct, stage, processedSec) => emitProgress('copying', pct, stage, processedSec),
      );
    } else {
      await runWebCodecsReencode(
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
      };
    }

    return {
      usedMode: useMode,
      fileName: suggestedFileName,
      bytesWritten,
      elapsedSec,
      streamedToDisk: true,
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

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

function assertClipDecodable(clip: ClipMetadata): void {
  if (!clip.canDecodeVideo) {
    throw new Error(
      `Browser cannot decode video codec '${clip.videoCodecString ?? clip.videoCodec ?? 'unknown'}' in ${clip.name}. Try converting to H.264/AVC externally or using a browser with HEVC/AV1 support.`,
    );
  }
  if (clip.hasAudio && !clip.canDecodeAudio) {
    throw new Error(
      `Browser cannot decode audio codec '${clip.audioCodecString ?? clip.audioCodec ?? 'unknown'}' in ${clip.name}.`,
    );
  }
}

function wrapStageError(stage: string, clip: ClipMetadata, err: unknown): Error {
  if (isAbortError(err)) return err as Error;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.startsWith('[')) return err instanceof Error ? err : new Error(msg);
  const codec = clip.videoCodecString ?? clip.videoCodec ?? '?';
  return new Error(`[${stage}] ${clip.name} (${codec}): ${msg}`);
}

/**
 * Re-encode a single mismatched clip to match the dominant reference clip's codec,
 * resolution, FPS, and audio settings while preserving trim points.
 */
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

async function runPacketCopy(
  clips: ClipMetadata[],
  refIndex: number,
  output: Output,
  totalDuration: number,
  signal: AbortSignal | undefined,
  report: (pct: number, stage: string, processedSec: number) => void,
): Promise<void> {
  const refClip = clips[refIndex] ?? clips[0];
  const headInput = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(refClip.file),
  });

  let videoSource: EncodedVideoPacketSource;
  let audioSource: EncodedAudioPacketSource | null = null;
  let videoDecoderConfig: VideoDecoderConfig | null = null;
  let audioDecoderConfig: AudioDecoderConfig | null = null;

  try {
    const vTrack = await headInput.getPrimaryVideoTrack();
    if (!vTrack) throw new Error(`Missing video track in ${refClip.name}`);
    const vCodec = await vTrack.getCodec();
    if (!vCodec) throw new Error(`Unsupported video codec in ${refClip.name}`);

    videoDecoderConfig = await vTrack.getDecoderConfig();
    const rotation = await vTrack.getRotation();
    const flip = await vTrack.getFlip();

    videoSource = new EncodedVideoPacketSource(vCodec);
    output.addVideoTrack(videoSource, {
      rotation,
      flip,
      frameRate: refClip.fps ?? undefined,
      decoderConfig: videoDecoderConfig ?? undefined,
    });

    const aTrack = await headInput.getPrimaryAudioTrack();
    if (aTrack) {
      const aCodec = await aTrack.getCodec();
      if (aCodec) {
        audioDecoderConfig = await aTrack.getDecoderConfig();
        audioSource = new EncodedAudioPacketSource(aCodec);
        output.addAudioTrack(audioSource, {
          decoderConfig: audioDecoderConfig ?? undefined,
        });
      }
    }
  } finally {
    headInput.dispose();
  }

  await output.start();

  let clipOffset = 0;
  let maxVideoEnd = 0;
  let maxAudioEnd = 0;
  let videoSeq = 0;
  let audioSeq = 0;
  let sentVideoMeta = false;
  let sentAudioMeta = false;
  let lastReportTs = 0;

  for (let i = 0; i < clips.length; i++) {
    throwIfAborted(signal);
    const clip = clips[i];
    const trimStart = Math.max(0, clip.trimStart || 0);
    const trimEnd = Math.min(clip.durationSec, clip.trimEnd > 0 ? clip.trimEnd : clip.durationSec);
    const clipEffDur = effectiveClipDuration(clip);

    const input = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(clip.file),
    });

    try {
      const vTrack = await input.getPrimaryVideoTrack();
      const aTrack = await input.getPrimaryAudioTrack();
      if (!vTrack) throw new Error(`Missing video track in ${clip.name}`);

      const vSink = new EncodedPacketSink(vTrack);
      const vFirstTs = await vTrack.getFirstTimestamp();
      const targetStartAbs = vFirstTs + trimStart;
      const targetEndAbs = vFirstTs + trimEnd;

      const startKey =
        trimStart > 0.05
          ? (await vSink.getKeyPacket(targetStartAbs, { verifyKeyPackets: true })) ??
            (await vSink.getFirstKeyPacket({ verifyKeyPackets: true }))
          : await vSink.getFirstKeyPacket({ verifyKeyPackets: true });

      const vBaseTs = startKey ? startKey.timestamp : vFirstTs;
      const vClipStart = Math.max(clipOffset, maxVideoEnd);
      const actualStartRel = Math.max(0, vBaseTs - vFirstTs);

      const pumpVideo = async () => {
        for await (const pkt of vSink.packets(startKey ?? undefined)) {
          throwIfAborted(signal);
          if (pkt.timestamp > targetEndAbs + 0.001) {
            break;
          }
          const shiftedTs = Math.max(0, pkt.timestamp - vBaseTs + vClipStart);
          const cloned = pkt.clone({
            timestamp: shiftedTs,
            sequenceNumber: videoSeq++,
          });
          const meta = !sentVideoMeta && videoDecoderConfig ? { decoderConfig: videoDecoderConfig } : undefined;
          sentVideoMeta = true;
          await videoSource.add(cloned, meta);
          const endTs = shiftedTs + pkt.duration;
          if (endTs > maxVideoEnd) maxVideoEnd = endTs;

          const now = performance.now();
          if (now - lastReportTs > 120) {
            lastReportTs = now;
            const processed = Math.min(totalDuration, endTs);
            report(
              (processed / totalDuration) * 98,
              `Copying clip ${i + 1}/${clips.length}: ${clip.name}`,
              processed,
            );
          }
        }
      };

      const pumpAudio = async () => {
        if (!audioSource || !aTrack) return;
        const aSink = new EncodedPacketSink(aTrack);
        const aFirstTs = await aTrack.getFirstTimestamp();
        const aStartAbs = aFirstTs + actualStartRel;
        const aEndAbs = aFirstTs + trimEnd;
        const aStartPkt =
          actualStartRel > 0.05
            ? (await aSink.getPacket(aStartAbs)) ?? (await aSink.getFirstPacket())
            : await aSink.getFirstPacket();

        const aBaseTs = aStartPkt ? aStartPkt.timestamp : aFirstTs;
        const aClipStart = Math.max(clipOffset, maxAudioEnd);

        for await (const pkt of aSink.packets(aStartPkt ?? undefined)) {
          throwIfAborted(signal);
          if (pkt.timestamp > aEndAbs + 0.001) {
            break;
          }
          const shiftedTs = Math.max(0, pkt.timestamp - aBaseTs + aClipStart);
          const cloned = pkt.clone({
            timestamp: shiftedTs,
            sequenceNumber: audioSeq++,
          });
          const meta = !sentAudioMeta && audioDecoderConfig ? { decoderConfig: audioDecoderConfig } : undefined;
          sentAudioMeta = true;
          await audioSource.add(cloned, meta);
          const endTs = shiftedTs + pkt.duration;
          if (endTs > maxAudioEnd) maxAudioEnd = endTs;
        }
      };

      await Promise.all([pumpVideo(), pumpAudio()]);
      clipOffset = Math.max(maxVideoEnd, maxAudioEnd, clipOffset + clipEffDur);
    } finally {
      input.dispose();
    }
  }

  videoSource.close();
  audioSource?.close();
}

async function runWebCodecsReencode(
  clips: ClipMetadata[],
  ref: ClipMetadata,
  targetResolution: TargetResolution,
  targetFpsMode: TargetFps,
  qualityPreset: QualityPreset,
  container: OutputContainer,
  output: Output,
  totalDuration: number,
  signal: AbortSignal | undefined,
  report: (pct: number, stage: string, processedSec: number) => void,
  decoderAccel: 'no-preference' | 'prefer-software' = 'no-preference',
  onTelemetry?: TelemetryCallback,
): Promise<void> {
  clips.forEach(assertClipDecodable);

  const { width, height } = resolveTargetResolution(ref, targetResolution);
  const cfrFps = resolveTargetFps(ref, targetFpsMode);
  const quality = resolveQuality(qualityPreset);
  const preferredVideo =
    container === 'mkv' ? (['avc', 'hevc', 'vp9', 'av1'] as const) : (['avc', 'hevc', 'av1'] as const);
  const preferredAudio: AudioCodec[] = container === 'mkv' ? ['aac', 'opus'] : ['aac'];

  const { codec: videoCodec, preferHardware } = await selectBestVideoCodec(
    [...preferredVideo],
    width,
    height,
  );
  const fullCodecString = await resolveMatchingFullCodecString(
    videoCodec,
    ref.videoCodec,
    ref.videoCodecString,
    width,
    height,
    cfrFps ?? 30,
    preferHardware,
  );
  const anyAudio = clips.some((c) => c.hasAudio) || ref.hasAudio;
  const targetSampleRate = ref.sampleRate || 48000;
  const targetChannels = ref.channels || 2;
  const audioCodec = anyAudio
    ? ((await getFirstEncodableAudioCodec(preferredAudio, {
        numberOfChannels: targetChannels,
        sampleRate: targetSampleRate,
      })) ?? 'aac')
    : null;

  onTelemetry?.({
    event: 'encode_config_selected',
    timings: { totalDurationSec: Number(totalDuration.toFixed(2)), clipCount: clips.length },
    context: {
      videoCodec,
      fullCodecString: fullCodecString ?? null,
      audioCodec,
      preferHardware,
      decoderAccel,
      width,
      height,
      cfrFps: cfrFps ?? 'vfr',
      quality: qualityPreset,
      container,
      sampleRate: targetSampleRate,
      channels: targetChannels,
    },
  });

  const videoSource = new VideoSampleSource({
    codec: videoCodec,
    quality,
    keyFrameInterval: 2,
    sizeChangeBehavior: 'contain',
    hardwareAcceleration: preferHardware ? 'prefer-hardware' : 'no-preference',
    ...(fullCodecString ? { fullCodecString } : {}),
  });
  output.addVideoTrack(videoSource, cfrFps ? { frameRate: cfrFps } : undefined);

  let audioSource: AudioSampleSource | null = null;
  if (anyAudio && audioCodec) {
    audioSource = new AudioSampleSource({
      codec: audioCodec,
      quality,
    });
    output.addAudioTrack(audioSource);
  }

  await output.start();

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create OffscreenCanvas 2D context.');

  let clipOffset = 0;
  let maxVideoEnd = 0;
  let maxAudioEnd = 0;
  let cfrFrameIdx = 0;
  let lastReportTs = 0;

  for (let i = 0; i < clips.length; i++) {
    throwIfAborted(signal);
    const clip = clips[i];
    const trimStart = Math.max(0, clip.trimStart || 0);
    const trimEnd = Math.min(clip.durationSec, clip.trimEnd > 0 ? clip.trimEnd : clip.durationSec);
    const clipEffDur = effectiveClipDuration(clip);

    const input = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(clip.file),
    });

    try {
      const vTrack = await input.getPrimaryVideoTrack();
      const aTrack = await input.getPrimaryAudioTrack();
      if (!vTrack) throw new Error(`Missing video track in ${clip.name}`);

      const vFirstTs = await vTrack.getFirstTimestamp();
      const hasStartTrim = trimStart > 0.05;
      const hasEndTrim = trimEnd < clip.durationSec - 0.05;
      const vStartAbs = vFirstTs + trimStart;
      const vEndAbs = vFirstTs + trimEnd;
      const rangeStart = hasStartTrim ? vStartAbs : undefined;
      const rangeEnd = hasEndTrim ? vEndAbs : undefined;
      const vClipStart = Math.max(clipOffset, maxVideoEnd);

      let clipFramesPushed = 0;

      const pumpVideoWithAccel = async (accel: 'no-preference' | 'prefer-software'): Promise<number> => {
        const vSink = new VideoSampleSink(vTrack, { hardwareAcceleration: accel });
        const frameStep = cfrFps ? 1 / cfrFps : 0;
        const clipStartTick = cfrFps ? Math.max(cfrFrameIdx, Math.round(clipOffset * cfrFps)) : 0;
        if (cfrFps) cfrFrameIdx = clipStartTick;
        const clipBaseTs = cfrFps ? clipStartTick * frameStep : vClipStart;
        const baseOffsetAnchor = hasStartTrim ? vStartAbs : vFirstTs;
        let framesOut = 0;

        for await (const sample of vSink.samples(rangeStart, rangeEnd)) {
          throwIfAborted(signal);
          const relTs = Math.max(0, sample.timestamp - baseOffsetAnchor);
          const dur = sample.duration > 0 ? sample.duration : 1 / (clip.fps || 30);

          try {
            const exactMatch =
              sample.displayWidth === width &&
              sample.displayHeight === height &&
              sample.rotation === 0 &&
              !sample.flip;

            if (!cfrFps) {
              const shiftedTs = clipBaseTs + relTs;
              if (exactMatch) {
                sample.setTimestamp(shiftedTs);
                clipFramesPushed++;
                await videoSource.add(sample);
              } else {
                ctx.fillStyle = '#000000';
                ctx.fillRect(0, 0, width, height);
                sample.drawWithFit(ctx, { fit: 'contain' });
                const normalized = new VideoSample(canvas, {
                  timestamp: shiftedTs,
                  duration: dur,
                });
                try {
                  clipFramesPushed++;
                  await videoSource.add(normalized);
                } finally {
                  normalized.close();
                }
              }
              framesOut++;
              const endTs = shiftedTs + dur;
              if (endTs > maxVideoEnd) maxVideoEnd = endTs;
            } else {
              const sampleEndGrid = clipBaseTs + relTs + dur;
              let emitted = 0;
              let paintedCanvas = false;

              while (
                cfrFrameIdx * frameStep < sampleEndGrid - frameStep * 0.25 &&
                emitted < 30
              ) {
                const gridTs = cfrFrameIdx * frameStep;
                if (!paintedCanvas) {
                  ctx.fillStyle = '#000000';
                  ctx.fillRect(0, 0, width, height);
                  sample.drawWithFit(ctx, { fit: 'contain' });
                  paintedCanvas = true;
                }
                const paced = new VideoSample(canvas, {
                  timestamp: gridTs,
                  duration: frameStep,
                });
                try {
                  clipFramesPushed++;
                  await videoSource.add(paced);
                } finally {
                  paced.close();
                }
                cfrFrameIdx++;
                emitted++;
                framesOut++;
                const endTs = gridTs + frameStep;
                if (endTs > maxVideoEnd) maxVideoEnd = endTs;
              }
            }
          } finally {
            sample.close();
          }

          const now = performance.now();
          if (now - lastReportTs > 150) {
            lastReportTs = now;
            const processed = Math.min(totalDuration, maxVideoEnd);
            report(
              (processed / totalDuration) * 98,
              `Encoding clip ${i + 1}/${clips.length}: ${clip.name}${preferHardware ? ' (GPU)' : ''}`,
              processed,
            );
          }
        }
        return framesOut;
      };

      const pumpVideo = async () => {
        try {
          await pumpVideoWithAccel(decoderAccel);
        } catch (err) {
          if (isAbortError(err)) throw err;
          if (decoderAccel !== 'prefer-software' && clipFramesPushed === 0) {
            onTelemetry?.({
              event: 'decoder_sw_fallback',
              level: 'warn',
              error: err,
              context: {
                scope: 'pumpVideo',
                clipName: clip.name,
                videoCodec: clip.videoCodecString ?? clip.videoCodec,
              },
            });
            try {
              await pumpVideoWithAccel('prefer-software');
              return;
            } catch (swErr) {
              throw wrapStageError('Video Decode (SW fallback)', clip, swErr);
            }
          }
          throw wrapStageError('Video Decode', clip, err);
        }
      };

      const pumpAudio = async () => {
        if (!audioSource) return;
        const aClipStart = Math.max(clipOffset, maxAudioEnd);

        if (!aTrack) {
          const silents = createSilentSamples(
            clipEffDur,
            aClipStart,
            targetSampleRate,
            targetChannels,
          );
          for (const s of silents) {
            throwIfAborted(signal);
            try {
              await audioSource.add(s);
              if (s.timestamp + s.duration > maxAudioEnd) {
                maxAudioEnd = s.timestamp + s.duration;
              }
            } finally {
              s.close();
            }
          }
          return;
        }

        const aFirstTs = await aTrack.getFirstTimestamp();
        const aStartAbs = aFirstTs + trimStart;
        const aEndAbs = aFirstTs + trimEnd;
        const aRangeStart = hasStartTrim ? aStartAbs : undefined;
        const aRangeEnd = hasEndTrim ? aEndAbs : undefined;
        const aBaseOffsetAnchor = hasStartTrim ? aStartAbs : aFirstTs;
        const aSink = new AudioSampleSink(aTrack);

        try {
          for await (const sample of aSink.samples(aRangeStart, aRangeEnd)) {
            throwIfAborted(signal);
            const shiftedTs = Math.max(0, sample.timestamp - aBaseOffsetAnchor + aClipStart);
            try {
              if (
                sample.sampleRate === targetSampleRate &&
                sample.numberOfChannels === targetChannels
              ) {
                sample.setTimestamp(shiftedTs);
                await audioSource.add(sample);
                if (shiftedTs + sample.duration > maxAudioEnd) {
                  maxAudioEnd = shiftedTs + sample.duration;
                }
              } else {
                const resampled = resampleAudioSample(
                  sample,
                  targetSampleRate,
                  targetChannels,
                  shiftedTs,
                );
                try {
                  await audioSource.add(resampled);
                  if (resampled.timestamp + resampled.duration > maxAudioEnd) {
                    maxAudioEnd = resampled.timestamp + resampled.duration;
                  }
                } finally {
                  resampled.close();
                }
              }
            } finally {
              sample.close();
            }
          }
        } catch (err) {
          throw wrapStageError('Audio Decode', clip, err);
        }
      };

      await Promise.all([pumpVideo(), pumpAudio()]);
      clipOffset = Math.max(maxVideoEnd, maxAudioEnd, clipOffset + clipEffDur);
    } finally {
      input.dispose();
    }
  }

  videoSource.close();
  audioSource?.close();
}
