import type { ClipMetadata, CompatibilityReport, MixMode, UsedMode } from '../types';
import { assertClipDecodable } from './common';

/** Export options that change which plan is possible. */
export interface PlanOptions {
  /** Even out loudness (needs audio re-encoding). */
  matchLoudness?: boolean;
  /** Fade length in seconds at every join; 0 or undefined = off (needs a full re-encode). */
  fadeSec?: number;
}

/**
 * Picks how the export runs:
 * - 'copy': every packet copied as-is (needs every clip to match).
 * - 'audio': video copied as-is, audio decoded and re-encoded. Used when only the audio
 *   differs, or when loudness matching is on and the video matches.
 * - 'reencode': everything re-encoded.
 * Lossless mode always means 'copy'; loudness matching and fades are ignored there.
 */
export function chooseMixPlan(mode: MixMode, compat: CompatibilityReport, opts: PlanOptions = {}): UsedMode {
  if (mode === 'copy') return 'copy';
  if (mode === 'reencode' || (opts.fadeSec ?? 0) > 0) return 'reencode';
  if (compat.canPacketCopy) return opts.matchLoudness ? 'audio' : 'copy';
  return compat.canCopyVideo ? 'audio' : 'reencode';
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
  if (clips.length < 2) return 'Please add at least 2 videos to mix.';

  if (mode === 'copy' && !compat.canPacketCopy) {
    // Packet copy writes every clip into one track with the reference clip's codec
    // headers; mismatched clips produce a file that plays back corrupted.
    const reasons = compat.reasons.slice(0, 3).join('; ');
    return `Lossless mode needs every clip to match ${compat.referenceName}. ${reasons}. Switch to Auto or Re-encode, or remove the mismatched clips.`;
  }

  const plan = chooseMixPlan(mode, compat, opts);
  if (plan === 'audio') {
    const bad = clips.find((c) => c.hasAudio && !c.canDecodeAudio);
    if (bad) {
      return `Browser cannot decode audio codec '${bad.audioCodecString ?? bad.audioCodec ?? 'unknown'}' in ${bad.name}.`;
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
}

/** What the export will do, in one line, for the badge above the Mix button. */
export function describeExportPlan(
  mode: MixMode,
  compat: CompatibilityReport,
  opts: PlanOptions = {},
): ExportPlan {
  const extras = [
    opts.matchLoudness ? 'Audio levels will be matched.' : '',
    (opts.fadeSec ?? 0) > 0 && mode !== 'copy' ? `${opts.fadeSec} s fades at every join.` : '',
  ]
    .filter(Boolean)
    .join(' ');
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
  if (mode !== 'copy' && chooseMixPlan(mode, compat, opts) === 'audio') {
    return {
      kind: 'audio',
      label: 'Lossless video, audio re-encoded',
      detail: compat.canPacketCopy
        ? 'Video is copied as-is. Audio is re-encoded to match levels.'
        : `Video is copied as-is. Only the audio differs: ${firstReason(compat)}`,
    };
  }
  if (compat.canPacketCopy) {
    return {
      kind: 'lossless',
      label: 'Instant lossless',
      detail: 'All clips match, so packets are copied as-is.',
    };
  }
  if (mode === 'copy') {
    return { kind: 'reencode', label: 'Lossless not possible', detail: firstReason(compat) };
  }
  return { kind: 'reencode', label: 'Full re-encode needed', detail: firstReason(compat) };
}

function firstReason(compat: CompatibilityReport): string {
  const reason = compat.reasons[0] ?? 'Clips use different formats.';
  const more = compat.reasons.length > 1 ? ` (+${compat.reasons.length - 1} more)` : '';
  return `${reason.replace(/^#\d+\s*/, '')}${more}`;
}
