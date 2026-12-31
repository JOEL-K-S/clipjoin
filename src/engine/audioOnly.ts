import {
  ALL_FORMATS,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  Input,
  Output,
  getFirstEncodableAudioCodec,
  type AudioCodec,
  type AudioSample,
} from 'mediabunny';
import { createSilentSamples, resampleAudioSample } from './audio';
import { effectiveClipDuration, throwIfAborted, wrapStageError } from './common';
import { fadeFactor } from './fade';
import type { ClipMetadata, MixSegment, TelemetryCallback } from '../types';

/**
 * Audio-only export: the same trimmed sequence, but only the sound.
 * Always re-encoded (no packet-copy path) so trims, per-clip volume/mute,
 * loudness gains and fades behave exactly like the video export.
 * AAC in an MP4 container (.m4a) is preferred; browsers without an AAC
 * encoder (e.g. Chrome on Linux) fall back to Opus in Ogg (.ogg).
 */

export interface AudioOnlySpec {
  codec: AudioCodec;
  /** File extension without the dot: 'm4a' for AAC, 'ogg' for Opus. */
  extension: string;
  mimeType: string;
  sampleRate: number;
  channels: number;
  bitrate: number;
}

type AudioShape = Pick<ClipMetadata, 'hasAudio' | 'channels' | 'sampleRate'>;

const AUDIO_EXTENSIONS = new Set(['mp3', 'm4a', 'aac', 'wav', 'wave', 'ogg', 'oga', 'opus', 'flac']);

/** Pure audio file (no picture), by extension or MIME type. */
export function isAudioFileName(name: string, mimeType = ''): boolean {
  if (mimeType.startsWith('audio/')) return true;
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return AUDIO_EXTENSIONS.has(ext);
}

/** True when at least one clip carries sound worth exporting. */
export function hasAnyAudio(clips: Array<Pick<ClipMetadata, 'hasAudio'>>): boolean {
  return clips.some((c) => c.hasAudio);
}

/**
 * Output channel count: the widest audio in the queue (surround stays
 * surround), capped at 6 (5.1). Silent clips contribute silence at this
 * width so timing is preserved.
 */
export function audioOnlyChannels(clips: AudioShape[]): number {
  const widest = clips.reduce(
    (max, c) => (c.hasAudio ? Math.max(max, c.channels ?? 2) : max),
    0,
  );
  return Math.min(6, Math.max(1, widest || 2));
}

/** Output sample rate: the widest clip's rate, else the first audio rate, else 48 kHz. */
export function audioOnlySampleRate(clips: AudioShape[]): number {
  const channels = audioOnlyChannels(clips);
  const widest = clips.find((c) => c.hasAudio && (c.channels ?? 2) >= channels && c.sampleRate);
  const first = clips.find((c) => c.hasAudio && c.sampleRate);
  return widest?.sampleRate ?? first?.sampleRate ?? 48000;
}

/** High-quality bitrate by channel count: 96k mono, 192k stereo, 384k surround. */
export function audioOnlyBitrate(channels: number): number {
  if (channels <= 1) return 96_000;
  if (channels === 2) return 192_000;
  return 384_000;
}

export function audioOnlyExtension(codec: AudioCodec): string {
  return codec === 'opus' ? 'ogg' : 'm4a';
}

export function audioOnlyMimeType(codec: AudioCodec): string {
  return codec === 'opus' ? 'audio/ogg' : 'audio/mp4';
}

/** Swap whatever extension a suggested name carries for the audio one. */
export function withAudioExtension(fileName: string, extension: string): string {
  const stem = fileName.replace(/\.[^.]+$/, '') || 'clipjoin';
  return `${stem}.${extension}`;
}

/** Rough output size for the estimate pill: bitrate × duration + container slack. */
export function estimateAudioOnlyBytes(durationSec: number, channels: number): number {
  return Math.max(0, durationSec) * (audioOnlyBitrate(channels) / 8) * 1.02;
}

/**
 * Pick the audio codec/container this browser can actually encode.
 * AAC (.m4a) first — it plays everywhere — then Opus (.ogg).
 */
export async function chooseAudioOnlySpec(clips: ClipMetadata[]): Promise<AudioOnlySpec> {
  const channels = audioOnlyChannels(clips);
  const sampleRate = audioOnlySampleRate(clips);
  const codec = await getFirstEncodableAudioCodec(['aac', 'opus'], {
    numberOfChannels: channels,
    sampleRate,
  });
  if (!codec) {
    throw new Error(
      `This browser can't encode audio (AAC/OPUS, ${sampleRate} Hz, ${channels} ch). Try another browser.`,
    );
  }
  return {
    codec,
    extension: audioOnlyExtension(codec),
    mimeType: audioOnlyMimeType(codec),
    sampleRate,
    channels,
    bitrate: audioOnlyBitrate(channels),
  };
}

/**
 * Decode each clip's kept range, resample to one format, apply the per-clip
 * gain (manual volume/mute and loudness matching arrive pre-combined in
 * `gains`), and encode a single audio track. Clips without audio — and gaps
 * where a clip's audio starts late or ends early — become silence of the
 * kept duration, so the sequence timing matches the video export.
 */
export async function runAudioOnlyExport(
  clips: ClipMetadata[],
  output: Output,
  spec: AudioOnlySpec,
  totalDuration: number,
  signal: AbortSignal | undefined,
  report: (pct: number, stage: string, processedSec: number) => void,
  gains?: number[],
  fadeSec = 0,
  onTelemetry?: TelemetryCallback,
): Promise<MixSegment[]> {
  const source = new AudioSampleSource({ codec: spec.codec, bitrate: spec.bitrate });
  output.addAudioTrack(source);
  await output.start();

  const segments: MixSegment[] = [];
  let clipOffset = 0;
  let maxAudioEnd = 0;
  let lastReportTs = 0;

  const addOwned = async (sample: AudioSample) => {
    try {
      await source.add(sample);
      maxAudioEnd = Math.max(maxAudioEnd, sample.timestamp + sample.duration);
    } finally {
      sample.close();
    }
  };

  /** Fill [from, to) with silence so the timeline never drifts. */
  const fillSilence = async (from: number, to: number) => {
    if (to - from < 0.02) return;
    for (const s of createSilentSamples(to - from, from, spec.sampleRate, spec.channels)) {
      if (signal?.aborted) s.close();
      throwIfAborted(signal);
      await addOwned(s);
    }
  };

  for (let i = 0; i < clips.length; i++) {
    throwIfAborted(signal);
    const clipStartMs = performance.now();
    const clip = clips[i];
    const segmentStart = clipOffset;
    const trimStart = Math.max(0, clip.trimStart || 0);
    const trimEnd = Math.min(clip.durationSec, clip.trimEnd > 0 ? clip.trimEnd : clip.durationSec);
    const clipEffDur = effectiveClipDuration(clip);
    const clipEnd = clipOffset + clipEffDur;
    const gain = gains?.[i] ?? 1;
    report(
      totalDuration > 0 ? (clipOffset / totalDuration) * 98 : 0,
      `Making audio ${i + 1}/${clips.length}: ${clip.name}`,
      clipOffset,
    );

    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(clip.file) });
    try {
      const aTrack = clip.hasAudio ? await input.getPrimaryAudioTrack() : null;
      if (!aTrack) {
        await fillSilence(clipOffset, clipEnd);
      } else {
        const aFirstTs = await aTrack.getFirstTimestamp();
        const aStartAbs = aFirstTs + trimStart;
        const aSink = new AudioSampleSink(aTrack);
        try {
          for await (const sample of aSink.samples(aStartAbs, aFirstTs + trimEnd)) {
            try {
              throwIfAborted(signal);
              const shiftedTs = Math.max(clipOffset, sample.timestamp - aStartAbs + clipOffset);
              if (shiftedTs >= clipEnd) continue;
              // Audio that starts late inside the kept range: silence first.
              if (maxAudioEnd < shiftedTs - 0.02 && maxAudioEnd >= clipOffset - 0.02) {
                await fillSilence(Math.max(clipOffset, maxAudioEnd), shiftedTs);
              }
              const envelope =
                fadeSec > 0
                  ? (offsetSec: number) =>
                      fadeFactor(shiftedTs - clipOffset + offsetSec, clipEffDur, fadeSec)
                  : undefined;
              await addOwned(
                resampleAudioSample(sample, spec.sampleRate, spec.channels, shiftedTs, gain, envelope),
              );
              const now = performance.now();
              if (now - lastReportTs > 120) {
                lastReportTs = now;
                const processed = Math.min(totalDuration, maxAudioEnd);
                report(
                  totalDuration > 0 ? (processed / totalDuration) * 98 : 0,
                  `Making audio ${i + 1}/${clips.length}: ${clip.name}`,
                  processed,
                );
              }
            } finally {
              sample.close();
            }
          }
        } catch (err) {
          throw wrapStageError('Audio Decode', clip, err);
        }
        // Audio track shorter than the kept range: pad the tail.
        await fillSilence(Math.max(clipOffset, maxAudioEnd), clipEnd);
      }
    } finally {
      input.dispose();
    }

    clipOffset = clipEnd;
    segments.push({ clipId: clip.id, startSec: segmentStart, endSec: clipOffset });
    onTelemetry?.({
      event: 'audio_only_clip_done',
      timings: {
        elapsedMs: Math.round(performance.now() - clipStartMs),
        durationSec: Number(clipEffDur.toFixed(2)),
      },
      context: {
        clipIndex: i,
        clipCount: clips.length,
        clipName: clip.name,
        gain: Number(gain.toFixed(3)),
        hasAudio: clip.hasAudio,
      },
    });
  }

  source.close();
  onTelemetry?.({
    event: 'audio_only_done',
    context: {
      codec: spec.codec,
      extension: spec.extension,
      sampleRate: spec.sampleRate,
      channels: spec.channels,
      bitrate: spec.bitrate,
      segmentCount: segments.length,
    },
  });
  return segments;
}
