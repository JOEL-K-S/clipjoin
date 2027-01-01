import {
  ALL_FORMATS,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  Input,
  Output,
  canEncodeAudio,
  getFirstEncodableAudioCodec,
  type AudioCodec,
  type AudioSample,
} from 'mediabunny';
import { createSilentSamples, resampleAudioSample } from './audio';
import { effectiveClipDuration, throwIfAborted, wrapStageError } from './common';
import { fadeFactor } from './fade';
import type { AudioFormat, ClipMetadata, MixSegment, TelemetryCallback } from '../types';

/**
 * Audio-only export: the same trimmed sequence, but only the sound.
 * Always re-encoded (no packet-copy path) so trims, per-clip volume/mute,
 * loudness gains and fades behave exactly like the video export.
 * MP3 is the default (it plays everywhere, including WhatsApp and old
 * players) via Mediabunny's LAME encoder extension, lazy-loaded only when
 * MP3 is chosen. M4A (AAC in MP4) is the smaller alternative; browsers
 * without an AAC encoder (e.g. Chrome on Linux) fall back to Opus (.ogg).
 */

export interface AudioOnlySpec {
  /** What the user picked; codec may differ (M4A falls back to Opus). */
  format: AudioFormat;
  codec: AudioCodec;
  /** File extension without the dot: 'mp3', 'm4a' for AAC, 'ogg' for Opus. */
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

/** Channels for a format: MP3 is mono/stereo only, so surround downmixes. */
export function audioOnlyChannelsForFormat(clips: AudioShape[], format: AudioFormat): number {
  const channels = audioOnlyChannels(clips);
  return format === 'mp3' ? Math.min(2, channels) : channels;
}

/** True when MP3 export will fold surround sound down to stereo. */
export function mp3DownmixesSurround(clips: AudioShape[]): boolean {
  return audioOnlyChannels(clips) > 2;
}

const MP3_SAMPLE_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];

/** Nearest sample rate the MP3 format supports (caps at 48 kHz). */
export function mp3SampleRate(rate: number): number {
  return MP3_SAMPLE_RATES.reduce((best, r) =>
    Math.abs(r - rate) < Math.abs(best - rate) ? r : best,
  );
}

/** Output sample rate: the widest clip's rate, else the first audio rate, else 48 kHz. */
export function audioOnlySampleRate(clips: AudioShape[]): number {
  const channels = audioOnlyChannels(clips);
  const widest = clips.find((c) => c.hasAudio && (c.channels ?? 2) >= channels && c.sampleRate);
  const first = clips.find((c) => c.hasAudio && c.sampleRate);
  return widest?.sampleRate ?? first?.sampleRate ?? 48000;
}

/** High-quality bitrate: MP3 128k mono / 192k stereo; M4A 96k / 192k / 384k surround. */
export function audioOnlyBitrate(channels: number, format: AudioFormat = 'm4a'): number {
  if (channels <= 1) return format === 'mp3' ? 128_000 : 96_000;
  if (channels === 2) return 192_000;
  return 384_000;
}

export function audioOnlyExtension(codec: AudioCodec): string {
  return codec === 'mp3' ? 'mp3' : codec === 'opus' ? 'ogg' : 'm4a';
}

export function audioOnlyMimeType(codec: AudioCodec): string {
  return codec === 'mp3' ? 'audio/mpeg' : codec === 'opus' ? 'audio/ogg' : 'audio/mp4';
}

/** Swap whatever extension a suggested name carries for the audio one. */
export function withAudioExtension(fileName: string, extension: string): string {
  const stem = fileName.replace(/\.[^.]+$/, '') || 'clipjoin';
  return `${stem}.${extension}`;
}

/** Rough output size for the estimate pill: bitrate × duration + container slack. */
export function estimateAudioOnlyBytes(
  durationSec: number,
  channels: number,
  format: AudioFormat = 'm4a',
): number {
  const ch = format === 'mp3' ? Math.min(2, channels) : channels;
  return Math.max(0, durationSec) * (audioOnlyBitrate(ch, format) / 8) * 1.02;
}

let mp3EncoderReady: Promise<void> | null = null;

/**
 * Load + register the LAME MP3 encoder, once per realm (page or worker).
 * Dynamic import keeps ~0.5 MB out of the main bundle and the offline
 * precache; the service worker runtime-caches it after first online use.
 * A native MP3 encoder, where one exists, is left alone.
 */
export function ensureMp3Encoder(
  channels: number,
  sampleRate: number,
): Promise<void> {
  if (!mp3EncoderReady) {
    mp3EncoderReady = (async () => {
      if (await canEncodeAudio('mp3', { numberOfChannels: channels, sampleRate })) return;
      const { registerMp3Encoder } = await import('@mediabunny/mp3-encoder');
      registerMp3Encoder();
    })().catch((err) => {
      mp3EncoderReady = null; // allow a retry (e.g. back online)
      throw err;
    });
  }
  return mp3EncoderReady;
}

/**
 * Pick the audio codec/container this browser can actually encode.
 * MP3 loads its encoder on demand; M4A tries AAC first, then Opus (.ogg).
 */
export async function chooseAudioOnlySpec(
  clips: ClipMetadata[],
  format: AudioFormat = 'mp3',
): Promise<AudioOnlySpec> {
  const channels = audioOnlyChannelsForFormat(clips, format);
  const rawRate = audioOnlySampleRate(clips);
  const sampleRate = format === 'mp3' ? mp3SampleRate(rawRate) : rawRate;
  if (format === 'mp3') {
    try {
      await ensureMp3Encoder(channels, sampleRate);
    } catch {
      throw new Error(
        "The MP3 maker couldn't load (it downloads once, then works offline). " +
          'Check your connection and try again, or switch to M4A.',
      );
    }
    const codec = await getFirstEncodableAudioCodec(['mp3'], {
      numberOfChannels: channels,
      sampleRate,
    });
    if (!codec) {
      throw new Error("This browser can't make MP3 files. Switch to M4A and try again.");
    }
    return {
      format,
      codec,
      extension: audioOnlyExtension(codec),
      mimeType: audioOnlyMimeType(codec),
      sampleRate,
      channels,
      bitrate: audioOnlyBitrate(channels, format),
    };
  }
  const codec = await getFirstEncodableAudioCodec(['aac', 'opus'], {
    numberOfChannels: channels,
    sampleRate,
  });
  if (!codec) {
    throw new Error(
      `This browser can't encode audio (AAC/OPUS, ${sampleRate} Hz, ${channels} ch). Try MP3 or another browser.`,
    );
  }
  return {
    format,
    codec,
    extension: audioOnlyExtension(codec),
    mimeType: audioOnlyMimeType(codec),
    sampleRate,
    channels,
    bitrate: audioOnlyBitrate(channels, format),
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
