import type { AudioFormat, ClipMetadata, CompatibilityReport, MixMode, UsedMode } from '../types';
import { needsAudioFix, needsDecodeFix, undecodableAudioMessage } from './codecHelp';
import { assertClipDecodable } from './common';

export const MIN_GAIN_DB = -24;
export const MAX_GAIN_DB = 12;

/** Clamp dB to [MIN_GAIN_DB, MAX_GAIN_DB] and convert to linear amplitude multiplier (0 when muted). */
export function clipGainLinear(
  clip: Pick<ClipMetadata, 'hasAudio' | 'audioGainDb' | 'audioMuted'>,
): number {
  if (!clip.hasAudio || clip.audioMuted) return 0;
  const raw = clip.audioGainDb ?? 0;
  if (!Number.isFinite(raw) || raw === 0) return 1;
  const db = Math.min(MAX_GAIN_DB, Math.max(MIN_GAIN_DB, raw));
  return Math.pow(10, db / 20);
}

/** True when at least one clip with audio has a non-zero dB adjustment or is muted. */
export function hasCustomAudioGain(
  clips: Array<Pick<ClipMetadata, 'hasAudio' | 'audioGainDb' | 'audioMuted'>>,
): boolean {
  return clips.some((c) => c.hasAudio && (Boolean(c.audioMuted) || Math.abs(c.audioGainDb ?? 0) >= 0.05));
}

/** Format a clip's gain setting for UI badges and readouts (e.g. "0 dB", "+4.5 dB", "Muted"). */
export function formatGainDb(db = 0, muted = false): string {
  if (muted) return 'Muted';
  if (!Number.isFinite(db) || Math.abs(db) < 0.05) return '0 dB';
  const rounded = Math.round(db * 10) / 10;
  const text = Number.isInteger(rounded) ? `${rounded}.0` : String(rounded);
  return `${rounded > 0 ? `+${text}` : text} dB`;
}

/** Export options that change which plan is possible. */
export interface PlanOptions {
  /** Even out loudness (needs audio re-encoding). */
  matchLoudness?: boolean;
  /** At least one clip has a per-clip gain / mute override (needs audio re-encoding). */
  audioGain?: boolean;
  /** Fade length in seconds at every join; 0 or undefined = off (needs a full re-encode). */
  fadeSec?: number;
  /**
   * Allow in-band H.264 headers (avc3 in MP4, in-band SPS/PPS in MKV), so clips whose
   * video differs only in SPS/PPS can still be copied without re-encoding.
   */
  inbandHeaders?: boolean;
  /** Output container; only changes badge wording. */
  container?: 'mp4' | 'mkv';
  /**
   * Easy-mode format guarantee: the output must be exactly this size.
   * When not every clip already is exactly this size, Auto must re-encode
   * (contain-fit) instead of packet-copying at the clips' native size.
   * Ignored in Lossless ('copy') mode, like fades — Easy mode never uses it.
   */
  exactResolution?: { width: number; height: number; allClipsMatch: boolean };
  /**
   * Export only the sound. Always re-encodes audio (no packet copy), so
   * undecodable audio blocks it and shape/container choices don't apply.
   */
  audioOnly?: boolean;
  /** Audio-only format, for plan wording (MP3 default, or M4A). */
  audioFormat?: AudioFormat;
}

/** True when every clip is already exactly `width`x`height`. */
export function clipsMatchExactSize(
  clips: Array<Pick<ClipMetadata, 'width' | 'height'>>,
  width: number,
  height: number,
): boolean {
  return clips.length > 0 && clips.every((c) => c.width === width && c.height === height);
}

/** True when an exact-size guarantee forces a re-encode in Auto mode. */
export function exactSizeForcesReencode(opts: PlanOptions): boolean {
  return Boolean(opts.exactResolution && !opts.exactResolution.allClipsMatch);
}

/** True when the video can be packet-copied, with in-band headers if allowed. */
function videoCopyable(compat: CompatibilityReport, opts: PlanOptions): boolean {
  return compat.canCopyVideo || (Boolean(opts.inbandHeaders) && compat.inbandVideoOk);
}

/**
 * True when the export will copy the video with in-band headers: the clips' SPS/PPS
 * differ, the option is on and the plan copies video.
 */
export function usesInbandHeaders(
  mode: MixMode,
  compat: CompatibilityReport,
  opts: PlanOptions = {},
): boolean {
  if (compat.canCopyVideo || !opts.inbandHeaders || !compat.inbandVideoOk) return false;
  const plan = chooseMixPlan(mode, compat, opts);
  return plan === 'audio' || (plan === 'copy' && compat.audioMatches);
}

/**
 * Picks how the export runs:
 * - 'copy': every packet copied as-is (needs every clip to match).
 * - 'audio': video copied as-is, audio decoded and re-encoded. Used when only the audio
 *   differs, or when loudness matching is on and the video matches.
 * - 'reencode': everything re-encoded.
 * Lossless mode always means 'copy'; loudness matching and fades are ignored there.
 * With `inbandHeaders`, video that differs only in SPS/PPS counts as copyable.
 */
export function chooseMixPlan(mode: MixMode, compat: CompatibilityReport, opts: PlanOptions = {}): UsedMode {
  if (opts.audioOnly) return 'audio-only';
  if (mode === 'copy') return 'copy';
  if (mode === 'reencode' || (opts.fadeSec ?? 0) > 0 || exactSizeForcesReencode(opts)) {
    return 'reencode';
  }
  if (!videoCopyable(compat, opts)) return 'reencode';
  return compat.audioMatches && !opts.matchLoudness && !opts.audioGain ? 'copy' : 'audio';
}

/**
 * Clips that block the chosen plan because this browser cannot decode them.
 * A pure packet copy needs no decoders at all, so matching Dolby-audio
 * clips join losslessly without conversion; the audio plan needs audio
 * decoders; a full re-encode needs both. The UI offers the FFmpeg decode
 * fix for exactly these clips before showing a preflight error.
 */
export function decodeBlockersForPlan(
  clips: ClipMetadata[],
  mode: MixMode,
  compat: CompatibilityReport,
  opts: PlanOptions = {},
): ClipMetadata[] {
  const plan = chooseMixPlan(mode, compat, opts);
  if (plan === 'copy') return [];
  const seen = new Set<string>();
  return clips.filter((clip) => {
    // Audio-only decodes sound only, so an undecodable *video* track is fine.
    const blocks =
      plan === 'audio' || plan === 'audio-only' ? needsAudioFix(clip) : needsDecodeFix(clip);
    if (!blocks || seen.has(clip.id)) return false;
    seen.add(clip.id);
    return true;
  });
}

/**
 * Checks that a mix can succeed before any output file is created.
 * Returns a user-facing error message, or null when the job can start.
 */
export function preflightMix(
  clips: ClipMetadata[],
  mode: MixMode,
  compat: CompatibilityReport,
  opts: PlanOptions = {},
): string | null {
  if (clips.length === 0) return 'Please add a video first.';

  if (opts.audioOnly) {
    if (!clips.some((c) => c.hasAudio)) {
      return 'These videos have no sound, so there is no audio to export. Switch back to Video.';
    }
    const bad = clips.find((c) => c.hasAudio && !c.canDecodeAudio);
    if (bad) return undecodableAudioMessage(bad);
    return null;
  }

  if (clips.some((c) => !c.width && !c.height)) {
    return 'This project contains audio files, which have no picture to export as video. Switch output to Audio only, or remove the audio files.';
  }

  const inbandCopy = Boolean(opts.inbandHeaders) && compat.inbandVideoOk && compat.audioMatches;
  if (mode === 'copy' && !compat.canPacketCopy && !inbandCopy) {
    // Packet copy writes every clip into one track with the reference clip's codec
    // headers; mismatched clips produce a file that plays back corrupted.
    if (opts.inbandHeaders && compat.inbandVideoOk && !compat.audioMatches) {
      const audioSummary = stripVideoHeaderParts(firstReason(compat, 'Audio'));
      return `Lossless mode can't re-encode the audio, and it differs (${audioSummary}). Switch to Auto to copy the video (${inbandName(opts.container)}) and re-encode only the audio.`;
    }
    const reasons = compat.reasons.slice(0, 3).join('; ');
    if (!opts.inbandHeaders && compat.inbandVideoOk) {
      const action = compat.audioMatches
        ? 'Turn on "In-band headers (avc3)" to keep the video lossless, or switch to Auto or Re-encode.'
        : 'Switch to Auto and turn on "In-band headers (avc3)" to keep the video lossless, or remove the mismatched clips.';
      return `Lossless mode needs every clip to match ${compat.referenceName}. ${reasons}. ${action}`;
    }
    return `Lossless mode needs every clip to match ${compat.referenceName}. ${reasons}. Switch to Auto or Re-encode, or remove the mismatched clips.`;
  }

  const plan = chooseMixPlan(mode, compat, opts);
  if (plan === 'audio') {
    const bad = clips.find((c) => c.hasAudio && !c.canDecodeAudio);
    if (bad) {
      return undecodableAudioMessage(bad);
    }
  }
  if (plan === 'reencode') {
    for (const clip of clips) {
      try {
        assertClipDecodable(clip);
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    }
  }
  return null;
}

export interface ExportPlan {
  kind: 'lossless' | 'audio' | 'reencode';
  label: string;
  detail: string;
  /** The video is joined with in-band headers (avc3 / in-band SPS/PPS). */
  inband?: boolean;
}

/** Badge wording for the in-band header container: avc3 in MP4, plain in-band SPS/PPS in MKV. */
function inbandName(container: 'mp4' | 'mkv' | undefined): string {
  return container === 'mkv' ? 'in-band headers' : 'avc3';
}

/** What the export will do, in one line, for the badge above the Mix button. */
export function describeExportPlan(
  mode: MixMode,
  compat: CompatibilityReport,
  opts: PlanOptions = {},
): ExportPlan {
  const single = compat.profiles.reduce((n, p) => n + p.clipCount, 0) === 1;
  const extras = [
    opts.matchLoudness ? 'Audio levels will be matched.' : '',
    opts.audioGain ? 'Per-clip audio gains applied.' : '',
    (opts.fadeSec ?? 0) > 0 && mode !== 'copy' ? `${opts.fadeSec} s fades at every join.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  if (opts.audioOnly) {
    return {
      kind: 'audio',
      label: 'Audio only',
      detail: `Just the sound of the trimmed sequence, as a small ${opts.audioFormat === 'm4a' ? 'M4A audio file (OGG where AAC encoding is unavailable)' : 'MP3 audio file'}.${extras ? ` ${extras}` : ''}`,
    };
  }
  if (mode === 'reencode') {
    return {
      kind: 'reencode',
      label: 'Full re-encode',
      detail: `Re-encode mode is selected.${extras ? ` ${extras}` : ''}`,
    };
  }
  if (mode === 'auto' && (opts.fadeSec ?? 0) > 0) {
    return {
      kind: 'reencode',
      label: 'Full re-encode',
      detail: `Fades need every frame re-encoded. ${extras}`,
    };
  }
  if (mode === 'auto' && exactSizeForcesReencode(opts) && opts.exactResolution) {
    const { width, height } = opts.exactResolution;
    return {
      kind: 'reencode',
      label: 'Full re-encode',
      detail: `${single ? 'Your video' : 'Videos'} will be fitted into exactly ${width}×${height}.${extras ? ` ${extras}` : ''}`,
    };
  }
  const inband = usesInbandHeaders(mode, compat, opts);
  const via = inbandName(opts.container);
  const inbandNote = `Each clip keeps its own codec headers (${via}). Safari, QuickTime and some TV players can't play this.`;
  if (mode !== 'copy' && chooseMixPlan(mode, compat, opts) === 'audio') {
    const audioReasons = [
      opts.matchLoudness ? 'match levels' : '',
      opts.audioGain ? 'apply per-clip gain' : '',
    ]
      .filter(Boolean)
      .join(' and ');
    return {
      kind: 'audio',
      label: inband ? `Lossless video (needs ${via}), audio re-encoded` : 'Lossless video, audio re-encoded',
      detail: compat.audioMatches
        ? `Video is copied as-is. Audio is re-encoded to ${audioReasons || 'apply audio settings'}.${inband ? ` ${inbandNote}` : ''}`
        : `Video is copied as-is${inband ? ` (${via})` : ''}. The audio differs: ${firstReason(compat, 'Audio')}`,
      inband,
    };
  }
  if (compat.canPacketCopy) {
    return {
      kind: 'lossless',
      label: 'Instant lossless',
      detail: single
        ? 'Your video is copied as-is, with no re-encoding.'
        : 'All clips match, so packets are copied as-is.',
    };
  }
  if (inband) {
    return {
      kind: 'lossless',
      label: `Lossless (needs ${via})`,
      detail: `Packets are copied as-is. ${inbandNote}`,
      inband,
    };
  }
  if (mode === 'copy' && opts.inbandHeaders && compat.inbandVideoOk && !compat.audioMatches) {
    return {
      kind: 'reencode',
      label: 'Lossless not possible',
      detail: `Audio differs: ${stripVideoHeaderParts(firstReason(compat, 'Audio'))}. Switch to Auto to copy the video (${via}) and re-encode only the audio.`,
    };
  }
  const hint =
    !opts.inbandHeaders && compat.inbandVideoOk
      ? mode === 'copy' && !compat.audioMatches
        ? `. Switch to Auto and turn on "In-band headers (avc3)" to keep the video lossless.`
        : `. Turn on "In-band headers (avc3)" to keep the video lossless.`
      : opts.inbandHeaders && !compat.inbandVideoOk && compat.inbandReason && hasCodecOrHeaderDiff(compat)
        ? ` (in-band headers unavailable: ${compat.inbandReason})`
        : '';
  if (mode === 'copy') {
    return { kind: 'reencode', label: 'Lossless not possible', detail: firstReason(compat) + hint };
  }
  return { kind: 'reencode', label: 'Full re-encode needed', detail: firstReason(compat) + hint };
}

function hasCodecOrHeaderDiff(compat: CompatibilityReport): boolean {
  return compat.mismatchedIndices.some((idx) =>
    (compat.clipDiffs[idx] ?? []).some((tag) => tag === 'SPS/PPS' || tag === 'Codec'),
  );
}

/** Drop video header diffs already bridged by in-band headers so audio errors don't blame SPS/PPS. */
function stripVideoHeaderParts(reason: string): string {
  return reason
    .replace(/\bcodec parameter headers \(SPS\/PPS\) differ,\s*/g, '')
    .replace(/\bvideo profile \([^)]+\),\s*/g, '')
    .replace(/,\s*codec parameter headers \(SPS\/PPS\) differ\b/g, '')
    .replace(/,\s*video profile \([^)]+\)/g, '');
}

function firstReason(compat: CompatibilityReport, tag?: 'Audio'): string {
  const reasons = tag
    ? compat.mismatchedIndices
        .map((idx, k) => (compat.clipDiffs[idx]?.includes(tag) ? compat.reasons[k] : null))
        .filter((r): r is string => Boolean(r))
    : compat.reasons;
  const reason = reasons[0] ?? compat.reasons[0] ?? 'Clips use different formats.';
  const more = reasons.length > 1 ? ` (+${reasons.length - 1} more)` : '';
  return `${reason.replace(/^#\d+\s*/, '')}${more}`;
}
