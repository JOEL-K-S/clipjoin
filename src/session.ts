import type { ClipMetadata, TrimRange } from './types';

/** What is remembered about one queued clip. The file itself is only kept as a handle. */
export interface SessionEntry {
  name: string;
  sizeBytes: number;
  lastModified: number;
  fileHandle?: FileSystemFileHandle;
  trimStart: number;
  trimEnd: number;
  extraRanges?: TrimRange[];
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
  };
}

/** Put the saved trim back on a freshly probed clip, clamped to its real length. */
export function applySessionTrim(clip: ClipMetadata, entry: SessionEntry): ClipMetadata {
  const d = clip.durationSec;
  const clamp = (v: number) => Math.min(Math.max(0, v), d);
  const extra = (entry.extraRanges ?? [])
    .map((r) => ({ start: clamp(r.start), end: clamp(r.end) }))
    .filter((r) => r.end - r.start >= 0.1);
  const start = clamp(entry.trimStart);
  const end = entry.trimEnd > 0 ? clamp(entry.trimEnd) : d;
  return {
    ...clip,
    trimStart: start,
    trimEnd: end > start ? end : d,
    extraRanges: extra.length ? extra : undefined,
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
