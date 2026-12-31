import {
  ALL_FORMATS,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  Input,
  Output,
  VideoSample,
  VideoSampleSink,
  VideoSampleSource,
  getFirstEncodableAudioCodec,
  type AudioCodec,
} from 'mediabunny';
import { selectBestVideoCodec } from '../gpu';
import { createSilentSamples, resampleAudioSample } from './audio';
import { fadeFactor, inFadeZone } from './fade';
import { SubtitleFeeder } from './subtitles';
import {
  assertClipDecodable,
  effectiveClipDuration,
  isAbortError,
  resolveMatchingFullCodecString,
  resolveQuality,
  resolveTargetFps,
  resolveTargetResolution,
  throwIfAborted,
  wrapStageError,
} from './common';
import type {
  ClipMetadata,
  MixSegment,
  OutputContainer,
  QualityPreset,
  TargetFps,
  TargetResolution,
  TelemetryCallback,
} from '../types';

export async function runWebCodecsReencode(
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
  /** Optional linear gain per clip (loudness matching), same order as `clips`. */
  gains?: number[],
  /** Fade to black/silence at both ends of every clip, in seconds (0 = off). */
  fadeSec = 0,
  embedCaptions = true,
): Promise<MixSegment[]> {
  clips.forEach(assertClipDecodable);

  const { width, height } = resolveTargetResolution(ref, targetResolution);
  const cfrFps = resolveTargetFps(ref, targetFpsMode);
  const quality = resolveQuality(qualityPreset);
  // Both MP4 and MKV can carry all of these. Order = preference; later entries are
  // fallbacks for browsers that can't encode the earlier ones (e.g. Chrome on Linux
  // has no AAC encoder).
  const preferredVideo = ['avc', 'hevc', 'vp9', 'av1'] as const;
  const preferredAudio: AudioCodec[] = ['aac', 'opus'];

  const { codec: videoCodec, preferHardware } = await selectBestVideoCodec(
    [...preferredVideo],
    width,
    height,
  );
  if (!videoCodec) {
    throw new Error(
      `This browser can't encode ${width}×${height} video. Choose 1080 quality (smaller & faster) or try another browser.`,
    );
  }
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
    ? await getFirstEncodableAudioCodec(preferredAudio, {
        numberOfChannels: targetChannels,
        sampleRate: targetSampleRate,
      })
    : null;
  if (anyAudio && !audioCodec) {
    throw new Error(
      `This browser can't encode audio (${preferredAudio.join('/').toUpperCase()}, ${targetSampleRate} Hz, ${targetChannels} ch). Try Lossless mode or another browser.`,
    );
  }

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
  const subtitles = SubtitleFeeder.createIfNeeded(output, clips, embedCaptions);

  await output.start();

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not create OffscreenCanvas 2D context.');

  let clipOffset = 0;
  let maxVideoEnd = 0;
  let maxAudioEnd = 0;
  let cfrFrameIdx = 0;
  let lastReportTs = 0;
  const encodeStartMs = performance.now();
  let totalFramesEncoded = 0;

  const segments: MixSegment[] = [];
  for (let i = 0; i < clips.length; i++) {
    throwIfAborted(signal);
    const clipStartMs = performance.now();
    let usedSwFallback = false;
    const clip = clips[i];
    const segmentStart = clipOffset;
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
      const subSegStart = cfrFps ? Math.max(cfrFrameIdx, Math.round(clipOffset * cfrFps)) / cfrFps : vClipStart;
      await subtitles?.pushSegment(i, subSegStart, trimStart, trimEnd);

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

            // Fade: darken the frame by drawing black over it with (1 - factor) opacity.
            const fade = fadeFactor(relTs + dur / 2, clipEffDur, fadeSec);
            const applyFade = (f: number = fade) => {
              if (f >= 1) return;
              ctx.fillStyle = `rgba(0, 0, 0, ${(1 - f).toFixed(3)})`;
              ctx.fillRect(0, 0, width, height);
            };

            if (!cfrFps) {
              const shiftedTs = clipBaseTs + relTs;
              if (exactMatch && fade >= 1) {
                sample.setTimestamp(shiftedTs);
                clipFramesPushed++;
                await videoSource.add(sample);
              } else {
                ctx.fillStyle = '#000000';
                ctx.fillRect(0, 0, width, height);
                sample.drawWithFit(ctx, { fit: 'contain' });
                applyFade();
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
              let paintedFade = -1; // fade level the canvas currently shows; -1 = not painted

              while (cfrFrameIdx * frameStep < sampleEndGrid - frameStep * 0.25 && emitted < 30) {
                const gridTs = cfrFrameIdx * frameStep;
                // One source frame can fill several output frames (e.g. 24 fps into 60 fps),
                // so the fade level is worked out for each output frame, not once per source frame.
                const frameFade = fadeFactor(gridTs - clipBaseTs + frameStep / 2, clipEffDur, fadeSec);
                if (paintedFade < 0 || Math.abs(frameFade - paintedFade) > 1e-3) {
                  ctx.fillStyle = '#000000';
                  ctx.fillRect(0, 0, width, height);
                  sample.drawWithFit(ctx, { fit: 'contain' });
                  applyFade(frameFade);
                  paintedFade = frameFade;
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
              usedSwFallback = true;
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
          const silents = createSilentSamples(clipEffDur, aClipStart, targetSampleRate, targetChannels);
          for (const s of silents) {
            try {
              throwIfAborted(signal);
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
            const gain = gains?.[i] ?? 1;
            const relStart = Math.max(0, sample.timestamp - aBaseOffsetAnchor);
            const fading = inFadeZone(relStart, relStart + sample.duration, clipEffDur, fadeSec);
            const envelope = fading
              ? (offsetSec: number) => fadeFactor(relStart + offsetSec, clipEffDur, fadeSec)
              : undefined;
            try {
              if (
                gain === 1 &&
                !fading &&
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
                  gain,
                  envelope,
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
      totalFramesEncoded += clipFramesPushed;
      const clipElapsedMs = Math.round(performance.now() - clipStartMs);
      onTelemetry?.({
        event: 'encode_clip_done',
        timings: {
          elapsedMs: clipElapsedMs,
          framesEncoded: clipFramesPushed,
          fpsOut: clipElapsedMs > 0 ? Number(((clipFramesPushed * 1000) / clipElapsedMs).toFixed(1)) : null,
          durationSec: Number(clipEffDur.toFixed(2)),
        },
        context: {
          clipIndex: i,
          clipCount: clips.length,
          clipName: clip.name,
          videoCodec,
          audioCodec,
          decoder: usedSwFallback ? 'prefer-software' : decoderAccel,
          gain: Number((gains?.[i] ?? 1).toFixed(3)),
          fadeSec,
        },
      });
      clipOffset = Math.max(maxVideoEnd, maxAudioEnd, clipOffset + clipEffDur);
      segments.push({ clipId: clip.id, startSec: segmentStart, endSec: clipOffset });
    } finally {
      input.dispose();
    }
  }

  videoSource.close();
  audioSource?.close();
  await subtitles?.close();
  onTelemetry?.({
    event: 'encode_done',
    timings: {
      elapsedMs: Math.round(performance.now() - encodeStartMs),
      totalFramesEncoded,
      clipCount: clips.length,
      segmentCount: segments.length,
    },
    context: {
      videoCodec,
      fullCodecString: fullCodecString ?? null,
      audioCodec,
      preferHardware,
      width,
      height,
      cfrFps: cfrFps ?? 'vfr',
      quality: qualityPreset,
      container,
    },
  });
  return segments;
}
