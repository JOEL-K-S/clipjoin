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
  StreamTarget,
  VideoSample,
  VideoSampleSink,
  VideoSampleSource,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  type AudioCodec,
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
  TargetResolution,
} from './types';

export interface MixOptions {
  clips: ClipMetadata[];
  mode: MixMode;
  container: OutputContainer;
  targetResolution: TargetResolution;
  suggestedFileName: string;
  writableStream?: FileSystemWritableFileStream | null;
  signal?: AbortSignal;
  onProgress?: (progress: MixProgress) => void;
}

function makeEven(n: number): number {
  const rounded = Math.round(n);
  return rounded % 2 === 0 ? rounded : rounded + 1;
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

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Mixing cancelled by user.', 'AbortError');
  }
}

async function resampleAudioSample(
  sample: AudioSample,
  targetSampleRate: number,
  targetChannels: number,
  timestamp: number,
): Promise<AudioSample[]> {
  const buf = sample.toAudioBuffer();
  const outLength = Math.max(1, Math.round((buf.length / buf.sampleRate) * targetSampleRate));
  const offline = new OfflineAudioContext(targetChannels, outLength, targetSampleRate);
  const src = offline.createBufferSource();
  src.buffer = buf;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  return AudioSample.fromAudioBuffer(rendered, timestamp);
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
        format: 'f32-planar',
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
    0.01,
    clips.reduce((sum, c) => sum + c.durationSec, 0),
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

  emitProgress('preparing', 0, 'Initializing output container...', 0);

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
        container,
        output,
        totalDuration,
        signal,
        (pct, stage, processedSec) => emitProgress('reencoding', pct, stage, processedSec),
      );
    }

    throwIfAborted(signal);
    emitProgress('finalizing', 99, 'Finalizing container headers...', totalDuration);
    await output.finalize();

    const elapsedSec = (performance.now() - startMs) / 1000;
    emitProgress('done', 100, 'Completed!', totalDuration);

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
  // Inspect first clip to configure output tracks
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
    const input = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(clip.file),
    });

    try {
      const vTrack = await input.getPrimaryVideoTrack();
      const aTrack = await input.getPrimaryAudioTrack();
      if (!vTrack) throw new Error(`Missing video track in ${clip.name}`);

      const vSink = new EncodedPacketSink(vTrack);
      const firstKey = await vSink.getFirstKeyPacket({ verifyKeyPackets: true });
      const vBaseTs = firstKey ? firstKey.timestamp : await vTrack.getFirstTimestamp();
      const vClipStart = Math.max(clipOffset, maxVideoEnd);

      const pumpVideo = async () => {
        for await (const pkt of vSink.packets(firstKey ?? undefined)) {
          throwIfAborted(signal);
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
        const aBaseTs = await aTrack.getFirstTimestamp();
        const aClipStart = Math.max(clipOffset, maxAudioEnd);

        for await (const pkt of aSink.packets()) {
          throwIfAborted(signal);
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
      clipOffset = Math.max(maxVideoEnd, maxAudioEnd, clipOffset + clip.durationSec);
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
  container: OutputContainer,
  output: Output,
  totalDuration: number,
  signal: AbortSignal | undefined,
  report: (pct: number, stage: string, processedSec: number) => void,
): Promise<void> {
  const { width, height } = resolveTargetResolution(clips, refIndex, targetResolution);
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
    bitrate: QUALITY_HIGH,
    keyFrameInterval: 2,
    sizeChangeBehavior: 'contain',
  });
  output.addVideoTrack(videoSource);

  let audioSource: AudioSampleSource | null = null;
  if (anyAudio && audioCodec) {
    audioSource = new AudioSampleSource({
      codec: audioCodec,
      bitrate: QUALITY_HIGH,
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
    const input = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(clip.file),
    });

    try {
      const vTrack = await input.getPrimaryVideoTrack();
      const aTrack = await input.getPrimaryAudioTrack();
      if (!vTrack) throw new Error(`Missing video track in ${clip.name}`);

      const vFirstTs = await vTrack.getFirstTimestamp();
      const vClipStart = Math.max(clipOffset, maxVideoEnd);

      const pumpVideo = async () => {
        const vSink = new VideoSampleSink(vTrack);
        for await (const sample of vSink.samples()) {
          throwIfAborted(signal);
          const shiftedTs = Math.max(0, sample.timestamp - vFirstTs + vClipStart);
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
            clip.durationSec,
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
        const aSink = new AudioSampleSink(aTrack);
        for await (const sample of aSink.samples()) {
          throwIfAborted(signal);
          const shiftedTs = Math.max(0, sample.timestamp - aFirstTs + aClipStart);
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
              const resampled = await resampleAudioSample(
                sample,
                targetSampleRate,
                targetChannels,
                shiftedTs,
              );
              for (const rs of resampled) {
                try {
                  await audioSource.add(rs);
                  if (rs.timestamp + rs.duration > maxAudioEnd) {
                    maxAudioEnd = rs.timestamp + rs.duration;
                  }
                } finally {
                  rs.close();
                }
              }
            }
          } finally {
            sample.close();
          }
        }
      };

      await Promise.all([pumpVideo(), pumpAudio()]);
      clipOffset = Math.max(maxVideoEnd, maxAudioEnd, clipOffset + clip.durationSec);
    } finally {
      input.dispose();
    }
  }

  videoSource.close();
  audioSource?.close();
}
