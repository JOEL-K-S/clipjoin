import type { ClipMetadata, CompatibilityReport, MixMode } from '../types';
import { assertClipDecodable } from './common';

/**
 * Checks that a mix can succeed before any output file is created.
 * Returns a user-facing error message, or null when the job can start.
 */
export function preflightMix(
  clips: ClipMetadata[],
  mode: MixMode,
  compat: CompatibilityReport,
): string | null {
  if (clips.length < 2) return 'Please add at least 2 videos to mix.';

  if (mode === 'copy' && !compat.canPacketCopy) {
    // Packet copy writes every clip into one track with the reference clip's codec
    // headers; mismatched clips produce a file that plays back corrupted.
    const reasons = compat.reasons.slice(0, 3).join('; ');
    return `Lossless mode needs every clip to match ${compat.referenceName}. ${reasons}. Switch to Auto or Re-encode, or remove the mismatched clips.`;
  }

  const willReencode = mode === 'reencode' || (mode === 'auto' && !compat.canPacketCopy);
  if (willReencode) {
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
  kind: 'lossless' | 'reencode';
  label: string;
  detail: string;
}

/** What the export will do, in one line, for the badge above the Mix button. */
export function describeExportPlan(mode: MixMode, compat: CompatibilityReport): ExportPlan {
  if (mode === 'reencode') {
    return { kind: 'reencode', label: 'Full re-encode', detail: 'Re-encode mode is selected.' };
  }
  if (compat.canPacketCopy) {
    return { kind: 'lossless', label: 'Instant lossless', detail: 'All clips match, so packets are copied as-is.' };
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
