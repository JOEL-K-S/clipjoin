import { normalizeCues } from './captions';
import type { CaptionCue, ClipMetadata, TrimRange } from './types';

/** What is remembered about one queued clip. The file itself is only kept as a handle. */
export interface SessionEntry {
  name: string;
  sizeBytes: number;
  lastModified: number;
  fileHandle?: FileSystemFileHandle;
  trimStart: number;
  trimEnd: number;
  extraRanges?: TrimRange[];
  audioGainDb?: number;
  audioMuted?: boolean;
  captions?: CaptionCue[];
}

export interface SavedSession {
  savedAt: number;
  entries: SessionEntry[];
}

export function toSessionEntry(clip: ClipMetadata): SessionEntry {
  return {
    name: clip.name,
    sizeBytes: clip.sizeBytes,
    lastModified: clip.file.lastModified ?? 0,
    fileHandle: clip.fileHandle,
    trimStart: clip.trimStart,
    trimEnd: clip.trimEnd,
    extraRanges: clip.extraRanges?.map((r) => ({ ...r })),
    ...(clip.audioGainDb ? { audioGainDb: clip.audioGainDb } : {}),
    ...(clip.audioMuted ? { audioMuted: true } : {}),
    ...(clip.captions && clip.captions.length > 0
      ? { captions: clip.captions.map((c) => ({ ...c })) }
      : {}),
  };
}

/** Put the saved trim back on a freshly probed clip, clamped to its real length. */
export function applySessionTrim(clip: ClipMetadata, entry: SessionEntry): ClipMetadata {
  const d = clip.durationSec;
  const clamp = (v: number) => Math.min(Math.max(0, v), d);
  const extra = (entry.extraRanges ?? [])
    .map((r) => ({ start: clamp(r.start), end: clamp(r.end) }))
    .filter((r) => r.end - r.start >= 0.1);
  let start = clamp(entry.trimStart);
  let end = entry.trimEnd > 0 ? clamp(entry.trimEnd) : d;
  if (end - start < 0.1) {
    // The saved first part no longer fits (the file got shorter): fall back to the first
    // surviving extra part, or to the whole clip, never to an empty range.
    const next = extra.shift();
    start = next ? next.start : 0;
    end = next ? next.end : d;
  }
  return {
    ...clip,
    trimStart: start,
    trimEnd: end,
    extraRanges: extra.length ? extra : undefined,
    ...(entry.audioGainDb ? { audioGainDb: entry.audioGainDb } : {}),
    ...(entry.audioMuted ? { audioMuted: true } : {}),
    ...(entry.captions && entry.captions.length > 0
      ? { captions: normalizeCues(entry.captions, d) }
      : {}),
  };
}

/**
 * Match files the user picked again to the entries that had no usable handle.
 * Name and size must both match; the same file can fill several entries (a clip
 * used twice). Returns entry index → file.
 */
export function matchFilesToEntries(
  entries: SessionEntry[],
  missing: number[],
  files: File[],
): Map<number, File> {
  const out = new Map<number, File>();
  for (const idx of missing) {
    const e = entries[idx];
    const hit = files.find((f) => f.name === e.name && f.size === e.sizeBytes);
    if (hit) out.set(idx, hit);
  }
  return out;
}

export function describeSession(s: SavedSession, now = Date.now()): string {
  const n = s.entries.length;
  const mins = Math.round((now - s.savedAt) / 60000);
  const ago =
    mins < 1
      ? 'just now'
      : mins < 60
        ? `${mins} min ago`
        : mins < 60 * 24
          ? `${Math.round(mins / 60)} h ago`
          : `${Math.round(mins / 1440)} d ago`;
  return `${n} clip${n === 1 ? '' : 's'}, saved ${ago}`;
}

/**
 * Put clips that were just located back into the queue without undoing what the user did
 * meanwhile. `current` is the queue as it is now (it may have reordered, trimmed, removed
 * or added clips); `slots` holds the restored clips by their saved position; `shown` is the
 * set of slot clips already in the queue before. Each newly located clip goes in front of
 * the first queued clip that was saved after it, or after the last one saved before it.
 */
export function mergeRestored<T>(current: T[], slots: Array<T | null>, shown: Set<T>): T[] {
  const out = [...current];
  const slotIndex = new Map<T, number>();
  slots.forEach((c, i) => {
    if (c) slotIndex.set(c, i);
  });
  slots.forEach((c, i) => {
    if (!c || shown.has(c)) return;
    const after = out.findIndex((x) => (slotIndex.get(x) ?? -1) > i);
    if (after >= 0) {
      out.splice(after, 0, c);
      return;
    }
    let before = -1;
    out.forEach((x, k) => {
      if (slotIndex.has(x)) before = k;
    });
    out.splice(before + 1, 0, c);
  });
  return out;
}
