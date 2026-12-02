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
  getFirstEncodableVideoCodec,
  type AudioCodec,
  type Quality,
  type StreamTargetChunk,
  type VideoCodec,
} from 'mediabunny';
import { analyzeCompatibility } from './probe';
import type {
  ClipMetadata,
  MixMode,
  MixProgress,
  MixResult,
  OutputContainer,
  QualityPreset,
  TargetResolution,
} from './types';

export interface MixOptions {
  clips: ClipMetadata[];
  mode: MixMode;
  container: OutputContainer;
  targetResolution: TargetResolution;
  quality: QualityPreset;
  suggestedFileName: string;
  writableStream?: FileSystemWritableFileStream | null;
  signal?: AbortSignal;
  onProgress?: (progress: MixProgress) => void;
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
  clips: ClipMetadata[],
  refIndex: number,
  targetResolution: TargetResolution,
): { width: number; height: number } {
  if (targetResolution === '1080p') return { width: 1920, height: 1080 };
  if (targetResolution === '720p') return { width: 1280, height: 720 };
  if (targetResolution === '4k') return { width: 3840, height: 2160 };
  const ref = clips[refIndex] ?? clips[0];
  return {
    width: makeEven(ref.width || 1920),
    height: makeEven(ref.height || 1080),
  };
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

export async function mixVideos(options: MixOptions): Promise<MixResult> {
  const {
    clips,
    mode,
    container,
    targetResolution,
    quality,
    suggestedFileName,
    writableStream,
    signal,
    onProgress,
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

  const emitProgress = (
    phase: MixProgress['phase'],
    percent: number,
    stage: string,
    processedSec: number,
  ) => {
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
      bytesWritten,
    });
  };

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
      await runPacketCopy(clips, output, totalDuration, signal, (pct, stage, processedSec) =>
        emitProgress('copying', pct, stage, processedSec),
      );
    } else {
      await runWebCodecsReencode(
        clips,
        compat.referenceIndex,
        targetResolution,
        quality,
        container,
        output,
        totalDuration,
        signal,
        (pct, stage, processedSec) => emitProgress('reencoding', pct, stage, processedSec),
      );
    }

    throwIfAborted(signal);
    emitProgress('finalizing', 99, 'Finalizing container headers…', totalDuration);
    await output.finalize();

    const elapsedSec = (performance.now() - startMs) / 1000;
    emitProgress('done', 100, 'Completed', totalDuration);

    let blob: Blob | undefined;
    if (target instanceof BufferTarget && target.buffer) {
      const mime = await output.getMimeType();
      blob = new Blob([target.buffer], { type: mime || 'video/mp4' });
      bytesWritten = blob.size;
    }

    return {
      usedMode: useMode,
      fileName: suggestedFileName,
      bytesWritten,
      elapsedSec,
      blob,
      streamedToDisk: Boolean(writableStream),
    };
  } catch (err) {
    try {
      if (output.state === 'started' || output.state === 'pending') {
        await output.cancel();
      }
    } catch {
      // Ignore cleanup errors during cancel
    }
    if (writableStream) {
      try {
        await writableStream.abort();
      } catch {
        // Ignore stream abort errors
      }
    }
    throw err;
  }
}

async function runPacketCopy(
  clips: ClipMetadata[],
  output: Output,
  totalDuration: number,
  signal: AbortSignal | undefined,
  report: (pct: number, stage: string, processedSec: number) => void,
): Promise<void> {
  const headInput = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(clips[0].file),
  });

  let videoSource: EncodedVideoPacketSource;
  let audioSource: EncodedAudioPacketSource | null = null;
  let videoDecoderConfig: VideoDecoderConfig | null = null;
  let audioDecoderConfig: AudioDecoderConfig | null = null;

  try {
    const vTrack = await headInput.getPrimaryVideoTrack();
    if (!vTrack) throw new Error(`Missing video track in ${clips[0].name}`);
    const vCodec = await vTrack.getCodec();
    if (!vCodec) throw new Error(`Unsupported video codec in ${clips[0].name}`);

    videoDecoderConfig = await vTrack.getDecoderConfig();
    const rotation = await vTrack.getRotation();
    const flip = await vTrack.getFlip();

    videoSource = new EncodedVideoPacketSource(vCodec);
    output.addVideoTrack(videoSource, {
      rotation,
      flip,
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
  refIndex: number,
  targetResolution: TargetResolution,
  qualityPreset: QualityPreset,
  container: OutputContainer,
  output: Output,
  totalDuration: number,
  signal: AbortSignal | undefined,
  report: (pct: number, stage: string, processedSec: number) => void,
): Promise<void> {
  const { width, height } = resolveTargetResolution(clips, refIndex, targetResolution);
  const quality = resolveQuality(qualityPreset);
  const preferredVideo: VideoCodec[] =
    container === 'mkv' ? ['avc', 'hevc', 'vp9', 'av1'] : ['avc', 'hevc', 'av1'];
  const preferredAudio: AudioCodec[] = container === 'mkv' ? ['aac', 'opus'] : ['aac'];

  const videoCodec =
    (await getFirstEncodableVideoCodec(preferredVideo, { width, height })) ?? 'avc';
  const anyAudio = clips.some((c) => c.hasAudio);
  const ref = clips[refIndex] ?? clips[0];
  const targetSampleRate = ref.sampleRate || 48000;
  const targetChannels = ref.channels || 2;
  const audioCodec = anyAudio
    ? ((await getFirstEncodableAudioCodec(preferredAudio, {
        numberOfChannels: targetChannels,
        sampleRate: targetSampleRate,
      })) ?? 'aac')
    : null;

  const videoSource = new VideoSampleSource({
    codec: videoCodec,
    quality,
    keyFrameInterval: 2,
    sizeChangeBehavior: 'contain',
  });
  output.addVideoTrack(videoSource);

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
      const vStartAbs = vFirstTs + trimStart;
      const vEndAbs = vFirstTs + trimEnd;
      const vClipStart = Math.max(clipOffset, maxVideoEnd);

      const pumpVideo = async () => {
        const vSink = new VideoSampleSink(vTrack);
        for await (const sample of vSink.samples(vStartAbs, vEndAbs)) {
          throwIfAborted(signal);
          const shiftedTs = Math.max(0, sample.timestamp - vStartAbs + vClipStart);
          const dur = sample.duration > 0 ? sample.duration : 1 / (clip.fps || 30);

          try {
            const exactMatch =
              sample.displayWidth === width &&
              sample.displayHeight === height &&
              sample.rotation === 0 &&
              !sample.flip;

            if (exactMatch) {
              sample.setTimestamp(shiftedTs);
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
                await videoSource.add(normalized);
              } finally {
                normalized.close();
              }
            }
          } finally {
            sample.close();
          }

          const endTs = shiftedTs + dur;
          if (endTs > maxVideoEnd) maxVideoEnd = endTs;

          const now = performance.now();
          if (now - lastReportTs > 150) {
            lastReportTs = now;
            const processed = Math.min(totalDuration, endTs);
            report(
              (processed / totalDuration) * 98,
              `Encoding clip ${i + 1}/${clips.length}: ${clip.name}`,
              processed,
            );
          }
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
        const aSink = new AudioSampleSink(aTrack);

        for await (const sample of aSink.samples(aStartAbs, aEndAbs)) {
          throwIfAborted(signal);
          const shiftedTs = Math.max(0, sample.timestamp - aStartAbs + aClipStart);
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
