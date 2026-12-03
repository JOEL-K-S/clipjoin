import type { ClipMetadata, TrimRange } from './types';

/** Shortest range worth keeping; anything shorter is dropped. */
export const MIN_RANGE_SEC = 0.1;

/** All kept ranges of a clip, in playback order. */
export function getRanges(clip: ClipMetadata): TrimRange[] {
  const end = clip.trimEnd > 0 ? clip.trimEnd : clip.durationSec;
  return [{ start: clip.trimStart || 0, end }, ...(clip.extraRanges ?? [])];
}

/**
 * Clamp ranges to the clip, sort them by start, merge overlaps and drop tiny ones.
 * Always returns at least one range (the whole clip if nothing valid is left).
 */
export function normalizeRanges(ranges: TrimRange[], durationSec: number): TrimRange[] {
  const clamped = ranges
    .map((r) => ({
      start: Math.min(Math.max(0, r.start), durationSec),
      end: Math.min(Math.max(0, r.end), durationSec),
    }))
    .filter((r) => r.end - r.start >= MIN_RANGE_SEC)
    .sort((a, b) => a.start - b.start);

  const merged: TrimRange[] = [];
  for (const r of clamped) {
    const last = merged[merged.length - 1];
    if (last && r.start < last.end) {
      last.end = Math.max(last.end, r.end);
    } else {
      merged.push({ ...r });
    }
  }
  return merged.length > 0 ? merged : [{ start: 0, end: durationSec }];
}

/** Store ranges on a clip (normalized). */
export function setRanges(clip: ClipMetadata, ranges: TrimRange[]): void {
  const [first, ...rest] = normalizeRanges(ranges, clip.durationSec);
  clip.trimStart = first.start;
  clip.trimEnd = first.end;
  clip.extraRanges = rest.length > 0 ? rest : undefined;
}

/** Total seconds kept across all ranges. */
export function keptDuration(clip: ClipMetadata): number {
  return getRanges(clip).reduce(
    (sum, r) => sum + Math.max(0, Math.min(clip.durationSec, r.end) - Math.max(0, r.start)),
    0,
  );
}

/** True when the clip keeps anything other than its full length. */
export function isTrimmed(clip: ClipMetadata): boolean {
  const ranges = getRanges(clip);
  return ranges.length > 1 || ranges[0].start > 0.05 || ranges[0].end < clip.durationSec - 0.05;
}

/**
 * Turn each multi-range clip into one single-range clip per kept part, so the mixing
 * engines (which only understand trimStart/trimEnd) join the parts in order.
 */
export function expandClipRanges(clips: ClipMetadata[]): ClipMetadata[] {
  return clips.flatMap((clip) => {
    const ranges = getRanges(clip);
    if (ranges.length === 1) return [{ ...clip, extraRanges: undefined }];
    return ranges.map((r, k) => ({
      ...clip,
      id: `${clip.id}#${k + 1}`,
      trimStart: r.start,
      trimEnd: r.end,
      extraRanges: undefined,
    }));
  });
}

/** Default new range: the next 10 s after the last kept range, if there is room. */
export function suggestNextRange(clip: ClipMetadata): TrimRange | null {
  const ranges = getRanges(clip);
  const lastEnd = ranges[ranges.length - 1].end;
  if (clip.durationSec - lastEnd < MIN_RANGE_SEC) {
    // No room after the last range; try the gap before the first one.
    if (ranges[0].start >= MIN_RANGE_SEC) return { start: 0, end: ranges[0].start };
    return null;
  }
  return { start: lastEnd, end: Math.min(clip.durationSec, lastEnd + 10) };
}
