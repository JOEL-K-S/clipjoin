import {
  ALL_FORMATS,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  Output,
  type AudioCodec,
  type AudioSample,
} from 'mediabunny';
import { createSilentSamples, resampleAudioSample } from './audio';
import { effectiveClipDuration, throwIfAborted, wrapStageError } from './common';
import {
  buildInbandDescription,
  inbandCodecString,
  inbandParamsFromDescription,
  maxClipLevel,
  withInbandParams,
  type InbandParams,
} from './inband';
import { GopTimestampGuard } from './exportErrors';
import { SubtitleFeeder } from './subtitles';
import type { ClipMetadata, MixSegment, TelemetryCallback } from '../types';

/**
 * When set, video packets are still copied untouched but audio is decoded, resampled
 * to one format, scaled by a per-clip gain and encoded again. Used when only the audio
 * differs between clips, or when loudness matching is on.
 */
export interface AudioReencodePlan {
  codec: AudioCodec;
  sampleRate: number;
  channels: number;
  bitrate: number;
  /** Linear gain per clip, same order as `clips`. */
  gains: number[];
}

export async function runPacketCopy(
  clips: ClipMetadata[],
  refIndex: number,
  output: Output,
  totalDuration: number,
  signal: AbortSignal | undefined,
  report: (pct: number, stage: string, processedSec: number) => void,
  audioPlan?: AudioReencodePlan,
  /**
   * Join clips whose SPS/PPS differ: every sync sample carries its clip's own SPS/PPS,
   * and MP4 output uses the 'avc3' sample entry. Off = classic avc1 with one header.
   */
  inband?: { container: 'mp4' | 'mkv' },
  onTelemetry?: TelemetryCallback,
  embedCaptions = true,
): Promise<MixSegment[]> {
  const refClip = clips[refIndex] ?? clips[0];
  const headInput = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(refClip.file),
  });

  let videoSource: EncodedVideoPacketSource;
  let audioSource: EncodedAudioPacketSource | null = null;
  let audioSampleSource: AudioSampleSource | null = null;
  let subtitles: SubtitleFeeder | undefined;
  let videoDecoderConfig: VideoDecoderConfig | null = null;
  let audioDecoderConfig: AudioDecoderConfig | null = null;

  try {
    const vTrack = await headInput.getPrimaryVideoTrack();
    if (!vTrack) throw new Error(`Missing video track in ${refClip.name}`);
    const vCodec = await vTrack.getCodec();
    if (!vCodec) throw new Error(`Unsupported video codec in ${refClip.name}`);

    videoDecoderConfig = await vTrack.getDecoderConfig();
    if (inband && videoDecoderConfig) {
      videoDecoderConfig = await inbandDecoderConfig(clips, videoDecoderConfig, inband.container);
    }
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
    if (audioPlan) {
      audioSampleSource = new AudioSampleSource({ codec: audioPlan.codec, bitrate: audioPlan.bitrate });
      output.addAudioTrack(audioSampleSource);
    } else if (aTrack) {
      const aCodec = await aTrack.getCodec();
      if (aCodec) {
        audioDecoderConfig = await aTrack.getDecoderConfig();
        audioSource = new EncodedAudioPacketSource(aCodec);
        output.addAudioTrack(audioSource, {
          decoderConfig: audioDecoderConfig ?? undefined,
        });
      }
    }
    subtitles = SubtitleFeeder.createIfNeeded(output, clips, embedCaptions);
  } finally {
    headInput.dispose();
  }

  await output.start();

  let clipOffset = 0;
  let maxVideoEnd = 0;
  let maxAudioEnd = 0;
  let videoSeq = 0;
  let audioSeq = 0;
  // Guards against sources whose key packet steps a frame before the
  // previous GOP's largest timestamp (issue #29); shifts that GOP forward.
  const videoTimestampGuard = new GopTimestampGuard();
  let sentVideoMeta = false;
  let sentAudioMeta = false;
  let lastReportTs = 0;
  const copyStartMs = performance.now();
  let totalVideoPackets = 0;
  let totalAudioPackets = 0;

  const segments: MixSegment[] = [];
  for (let i = 0; i < clips.length; i++) {
    throwIfAborted(signal);
    const clipStartMs = performance.now();
    let clipVideoPackets = 0;
    let clipAudioPackets = 0;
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

      const vSink = new EncodedPacketSink(vTrack);
      let inbandParams: InbandParams | null = null;
      if (inband) {
        try {
          inbandParams = inbandParamsFromDescription((await vTrack.getDecoderConfig())?.description);
        } catch (err) {
          throw wrapStageError('In-band headers', clip, err);
        }
      }
      const vFirstTs = await vTrack.getFirstTimestamp();
      const targetStartAbs = vFirstTs + trimStart;
      const targetEndAbs = vFirstTs + trimEnd;

      const startKey =
        trimStart > 0.05
          ? ((await vSink.getKeyPacket(targetStartAbs, { verifyKeyPackets: true })) ??
            (await vSink.getFirstKeyPacket({ verifyKeyPackets: true })))
          : await vSink.getFirstKeyPacket({ verifyKeyPackets: true });

      const vBaseTs = startKey ? startKey.timestamp : vFirstTs;
      const vClipStart = Math.max(clipOffset, maxVideoEnd);
      const actualStartRel = Math.max(0, vBaseTs - vFirstTs);
      const subSegStart = vClipStart + Math.max(0, trimStart - actualStartRel);
      await subtitles?.pushSegment(i, subSegStart, trimStart, trimEnd);

      const pumpVideo = async () => {
        for await (const pkt of vSink.packets(startKey ?? undefined)) {
          throwIfAborted(signal);
          if (pkt.timestamp > targetEndAbs + 0.001) {
            break;
          }
          const shiftedTs = videoTimestampGuard.next(
            Math.max(0, pkt.timestamp - vBaseTs + vClipStart),
            pkt.type === 'key',
          );
          const cloned = pkt.clone({
            timestamp: shiftedTs,
            sequenceNumber: videoSeq++,
            ...(inbandParams ? { data: withInbandParams(pkt.data, inbandParams, pkt.type === 'key') } : {}),
          });
          const meta =
            !sentVideoMeta && videoDecoderConfig ? { decoderConfig: videoDecoderConfig } : undefined;
          sentVideoMeta = true;
          await videoSource.add(cloned, meta);
          clipVideoPackets++;
          totalVideoPackets++;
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

      const pumpAudioReencode = async (source: AudioSampleSource, plan: AudioReencodePlan) => {
        const aClipStart = Math.max(clipOffset, maxAudioEnd);
        // Audio starts where the video actually starts (keyframe-snapped) so they stay in sync.
        const span = Math.max(0, trimEnd - actualStartRel);
        const addOwned = async (sample: AudioSample) => {
          try {
            await source.add(sample);
            clipAudioPackets++;
            totalAudioPackets++;
            if (sample.timestamp + sample.duration > maxAudioEnd)
              maxAudioEnd = sample.timestamp + sample.duration;
          } finally {
            sample.close();
          }
        };
        if (!aTrack || !clip.hasAudio) {
          for (const s of createSilentSamples(span, aClipStart, plan.sampleRate, plan.channels)) {
            if (signal?.aborted) s.close();
            throwIfAborted(signal);
            await addOwned(s);
          }
          return;
        }
        const gain = plan.gains[i] ?? 1;
        const aFirstTs = await aTrack.getFirstTimestamp();
        const aStartAbs = aFirstTs + actualStartRel;
        const aSink = new AudioSampleSink(aTrack);
        try {
          for await (const sample of aSink.samples(aStartAbs, aFirstTs + trimEnd)) {
            try {
              throwIfAborted(signal);
              const shiftedTs = Math.max(0, sample.timestamp - aStartAbs + aClipStart);
              await addOwned(resampleAudioSample(sample, plan.sampleRate, plan.channels, shiftedTs, gain));
            } finally {
              sample.close();
            }
          }
        } catch (err) {
          throw wrapStageError('Audio Decode', clip, err);
        }
      };

      const pumpAudio = async () => {
        if (audioSampleSource && audioPlan) return pumpAudioReencode(audioSampleSource, audioPlan);
        if (!audioSource || !aTrack) return;
        const aSink = new EncodedPacketSink(aTrack);
        const aFirstTs = await aTrack.getFirstTimestamp();
        const aStartAbs = aFirstTs + actualStartRel;
        const aEndAbs = aFirstTs + trimEnd;
        const aStartPkt =
          actualStartRel > 0.05
            ? ((await aSink.getPacket(aStartAbs)) ?? (await aSink.getFirstPacket()))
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
          const meta =
            !sentAudioMeta && audioDecoderConfig ? { decoderConfig: audioDecoderConfig } : undefined;
          sentAudioMeta = true;
          await audioSource.add(cloned, meta);
          clipAudioPackets++;
          totalAudioPackets++;
          const endTs = shiftedTs + pkt.duration;
          if (endTs > maxAudioEnd) maxAudioEnd = endTs;
        }
      };

      await Promise.all([pumpVideo(), pumpAudio()]);
      clipOffset = Math.max(maxVideoEnd, maxAudioEnd, clipOffset + clipEffDur);
      segments.push({ clipId: clip.id, startSec: segmentStart, endSec: clipOffset });
      onTelemetry?.({
        event: 'packet_copy_clip_done',
        timings: {
          elapsedMs: Math.round(performance.now() - clipStartMs),
          videoPackets: clipVideoPackets,
          audioPackets: clipAudioPackets,
          durationSec: Number(clipEffDur.toFixed(2)),
        },
        context: {
          clipIndex: i,
          clipCount: clips.length,
          clipName: clip.name,
          inband: Boolean(inbandParams),
          audioReencoded: Boolean(audioPlan),
          gain: audioPlan ? Number((audioPlan.gains[i] ?? 1).toFixed(3)) : 1,
        },
      });
    } finally {
      input.dispose();
    }
  }

  videoSource.close();
  audioSource?.close();
  audioSampleSource?.close();
  await subtitles?.close();
  onTelemetry?.({
    event: 'packet_copy_done',
    timings: {
      elapsedMs: Math.round(performance.now() - copyStartMs),
      totalVideoPackets,
      totalAudioPackets,
      segmentCount: segments.length,
    },
    context: {
      inband: Boolean(inband),
      container: inband?.container ?? null,
      audioReencode: audioPlan ? audioPlan.codec : null,
      timestampShiftedGops: videoTimestampGuard.shiftedGops,
    },
  });
  return segments;
}

/**
 * Output header for an in-band join: the first clip's avcC (so players that read only
 * the header start correctly), 4-byte NAL lengths, the highest level of all clips and,
 * for MP4, an 'avc3' sample entry so players expect parameter sets in the samples.
 */
async function inbandDecoderConfig(
  clips: ClipMetadata[],
  refConfig: VideoDecoderConfig,
  container: 'mp4' | 'mkv',
): Promise<VideoDecoderConfig> {
  const first = new Input({ formats: ALL_FORMATS, source: new BlobSource(clips[0].file) });
  try {
    const track = await first.getPrimaryVideoTrack();
    const firstConfig = track ? await track.getDecoderConfig() : null;
    if (!firstConfig?.description) {
      throw new Error(`Missing H.264 decoder configuration in ${clips[0].name}`);
    }
    const level = maxClipLevel(clips);
    return {
      ...refConfig,
      codec: inbandCodecString(refConfig.codec, level, container === 'mp4' ? 'avc3' : 'avc1'),
      description: buildInbandDescription(firstConfig.description, level),
    };
  } finally {
    first.dispose();
  }
}
