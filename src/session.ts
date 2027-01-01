import { normalizeCues } from './captions';
import type { CaptionCue, ClipMetadata, TrimRange } from './types';

export type SessionUiMode = 'simple' | 'advanced';
export type SessionEasyFormat = 'portrait' | 'landscape';
export type SessionEasyScreen = 'format' | 'add' | 'edit' | 'merge';
export type SessionOutputKind = 'video' | 'audio';
/** Audio-only export format chosen on Preview / Export settings. */
export type SessionAudioFormat = 'mp3' | 'm4a';
/** Easy export quality: 1080 default, or the source's original class (1440/4K). */
export type SessionEasyQuality = '1080' | 'original';

/** A saved project older than this is treated as expired and cleared silently. */
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** What is remembered about one queued clip. The file itself is only kept as a handle. */
export interface SessionEntry {
  name: string;
  sizeBytes: number;
  lastModified: number;
  /** Full source length, when known. Lets the resume screen total kept time. */
  durationSec?: number;
  fileHandle?: FileSystemFileHandle;
  trimStart: number;
  trimEnd: number;
  extraRanges?: TrimRange[];
  audioGainDb?: number;
  audioMuted?: boolean;
  captions?: CaptionCue[];
}

export interface SavedSession {
  /** Absent on sessions saved before project metadata existed. */
  version?: 2;
  savedAt: number;
  entries: SessionEntry[];
  format?: SessionEasyFormat;
  /** Video vs audio-only output, chosen on the Preview/Export screen. */
  outputKind?: SessionOutputKind;
  audioFormat?: SessionAudioFormat;
  /** Easy quality choice from the Preview screen (only offered above 1080 sources). */
  easyQuality?: SessionEasyQuality;
  easyScreen?: SessionEasyScreen;
  /** Index into entries of the clip open in the focused editor, if any. */
  focusedIndex?: number | null;
  uiMode?: SessionUiMode;
  /** The previous visit ended during export/work or otherwise unexpectedly. */
  interrupted?: boolean;
  /** Set when the project was exported successfully; suppresses the resume prompt. */
  completedAt?: number | null;
}

export type ResumeDecision =
  | { kind: 'prompt'; session: SavedSession }
  | {
      kind: 'fresh';
      clearSaved: boolean;
      reason: 'none' | 'empty' | 'expired' | 'corrupt' | 'completed';
    };

export interface SessionSummary {
  clipCount: number;
  /** Total kept (trimmed) seconds, or null when an old entry lacks durations. */
  keptDurationSec: number | null;
  names: string[];
  format: SessionEasyFormat | null;
  outputKind: SessionOutputKind | null;
  easyQuality: SessionEasyQuality | null;
  easyScreen: SessionEasyScreen | null;
  uiMode: SessionUiMode | null;
  savedAt: number;
  interrupted: boolean;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function sanitizeRanges(v: unknown): TrimRange[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const ranges = v
    .filter(isRecord)
    .map((r) => ({ start: finiteNumber(r.start), end: finiteNumber(r.end) }))
    .filter(
      (r): r is TrimRange =>
        r.start !== null && r.end !== null && r.start >= 0 && r.end - r.start >= 0.1,
    )
    .map((r) => ({ start: r.start, end: r.end }));
  return ranges.length ? ranges : undefined;
}

function sanitizeCaptions(v: unknown): CaptionCue[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const cues = v
    .filter(isRecord)
    .map((c, i) => {
      const startSec = finiteNumber(c.startSec);
      const endSec = finiteNumber(c.endSec);
      if (startSec === null || endSec === null || typeof c.text !== 'string') return null;
      return {
        id: typeof c.id === 'string' && c.id ? c.id : `cue-${i}`,
        startSec,
        endSec,
        text: c.text,
      };
    })
    .filter((c): c is CaptionCue => c !== null);
  return cues.length ? cues : undefined;
}

function sanitizeEntry(v: unknown): SessionEntry | null {
  if (!isRecord(v)) return null;
  const name = typeof v.name === 'string' ? v.name.trim().slice(0, 500) : '';
  const sizeBytes = finiteNumber(v.sizeBytes);
  if (!name || sizeBytes === null || sizeBytes < 0) return null;
  const trimStart = finiteNumber(v.trimStart);
  const trimEnd = finiteNumber(v.trimEnd);
  if (trimStart === null || trimEnd === null || trimStart < 0 || trimEnd < 0) return null;
  const durationSec = finiteNumber(v.durationSec);
  const gain = finiteNumber(v.audioGainDb);
  return {
    name,
    sizeBytes,
    lastModified: Math.max(0, finiteNumber(v.lastModified) ?? 0),
    ...(durationSec !== null && durationSec > 0 ? { durationSec } : {}),
    ...(isRecord(v.fileHandle) || typeof v.fileHandle === 'object'
      ? v.fileHandle
        ? { fileHandle: v.fileHandle as FileSystemFileHandle }
        : {}
      : {}),
    trimStart,
    trimEnd,
    ...(sanitizeRanges(v.extraRanges) ? { extraRanges: sanitizeRanges(v.extraRanges) } : {}),
    ...(gain !== null && gain !== 0
      ? { audioGainDb: Math.min(12, Math.max(-24, gain)) }
      : {}),
    ...(v.audioMuted === true ? { audioMuted: true } : {}),
    ...(sanitizeCaptions(v.captions) ? { captions: sanitizeCaptions(v.captions) } : {}),
  };
}

/**
 * Validate/migrate anything found in storage into a current SavedSession.
 * Old sessions ({ savedAt, entries }) load with metadata absent; corrupt,
 * empty, future-dated or expired records return null.
 */
export function normalizeSavedSession(raw: unknown, now = Date.now()): SavedSession | null {
  const decision = sessionResumeDecision(raw, now);
  return decision.kind === 'prompt' ? decision.session : null;
}

/** Decide, purely, whether startup should offer Resume / New project. */
export function sessionResumeDecision(raw: unknown, now = Date.now()): ResumeDecision {
  if (raw === null || raw === undefined) {
    return { kind: 'fresh', clearSaved: false, reason: 'none' };
  }
  if (!isRecord(raw) || !Array.isArray(raw.entries)) {
    return { kind: 'fresh', clearSaved: true, reason: 'corrupt' };
  }
  if (raw.entries.length === 0) {
    return { kind: 'fresh', clearSaved: true, reason: 'empty' };
  }
  const savedAt = finiteNumber(raw.savedAt);
  if (savedAt === null || savedAt <= 0 || savedAt > now + 5 * 60 * 1000) {
    return { kind: 'fresh', clearSaved: true, reason: 'corrupt' };
  }
  if (now - savedAt > SESSION_MAX_AGE_MS) {
    return { kind: 'fresh', clearSaved: true, reason: 'expired' };
  }
  const entries = raw.entries
    .map(sanitizeEntry)
    .filter((e): e is SessionEntry => e !== null);
  if (entries.length === 0) {
    return { kind: 'fresh', clearSaved: true, reason: 'corrupt' };
  }

  const completedAt = finiteNumber(raw.completedAt);
  // A completed project is not offered again — unless it was changed after
  // completion (savedAt moved past completedAt), which makes it live work.
  if (completedAt !== null && completedAt > 0 && savedAt <= completedAt + 1000) {
    return { kind: 'fresh', clearSaved: true, reason: 'completed' };
  }

  const format =
    raw.format === 'portrait' || raw.format === 'landscape' ? raw.format : undefined;
  const outputKind =
    raw.outputKind === 'video' || raw.outputKind === 'audio' ? raw.outputKind : undefined;
  const audioFormat =
    raw.audioFormat === 'mp3' || raw.audioFormat === 'm4a' ? raw.audioFormat : undefined;
  const easyQuality =
    raw.easyQuality === '1080' || raw.easyQuality === 'original' ? raw.easyQuality : undefined;
  const easyScreen =
    raw.easyScreen === 'format' ||
    raw.easyScreen === 'add' ||
    raw.easyScreen === 'edit' ||
    raw.easyScreen === 'merge'
      ? raw.easyScreen
      : undefined;
  const uiMode = raw.uiMode === 'simple' || raw.uiMode === 'advanced' ? raw.uiMode : undefined;
  const focusedRaw = finiteNumber(raw.focusedIndex);
  const focusedIndex =
    focusedRaw !== null &&
    Number.isInteger(focusedRaw) &&
    focusedRaw >= 0 &&
    focusedRaw < entries.length
      ? focusedRaw
      : null;

  return {
    kind: 'prompt',
    session: {
      version: 2,
      savedAt,
      entries,
      ...(format ? { format } : {}),
      ...(outputKind ? { outputKind } : {}),
      ...(audioFormat ? { audioFormat } : {}),
      ...(easyQuality ? { easyQuality } : {}),
      ...(easyScreen ? { easyScreen } : {}),
      focusedIndex,
      ...(uiMode ? { uiMode } : {}),
      ...(raw.interrupted === true ? { interrupted: true } : {}),
      completedAt: null,
    },
  };
}

export function toSessionEntry(clip: ClipMetadata): SessionEntry {
  return {
    // A converted clip (e.g. Dolby audio fixed to AAC) has no handle and
    // its file only exists in memory, so remember the original file's
    // identity: resume asks the user to locate it and re-offers conversion.
    name: clip.sourceName ?? clip.name,
    sizeBytes: clip.sourceSizeBytes ?? clip.sizeBytes,
    lastModified: clip.file.lastModified ?? 0,
    durationSec: clip.durationSec,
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

export function describeSavedAgo(savedAt: number, now = Date.now()): string {
  const mins = Math.round(Math.max(0, now - savedAt) / 60000);
  return mins < 1
    ? 'just now'
    : mins < 60
      ? `${mins} min ago`
      : mins < 60 * 24
        ? `${Math.round(mins / 60)} h ago`
        : `${Math.round(mins / 1440)} d ago`;
}

export function describeSession(s: SavedSession, now = Date.now()): string {
  const n = s.entries.length;
  return `${n} clip${n === 1 ? '' : 's'}, saved ${describeSavedAgo(s.savedAt, now)}`;
}

/** Visual summary for the focused Resume / New project screen. */
export function summarizeSession(s: SavedSession): SessionSummary {
  let kept = 0;
  let known = true;
  for (const e of s.entries) {
    const firstEnd = e.trimEnd > 0 ? e.trimEnd : e.durationSec;
    if (firstEnd === undefined) {
      known = false;
      break;
    }
    kept += Math.max(0, firstEnd - e.trimStart);
    for (const r of e.extraRanges ?? []) kept += Math.max(0, r.end - r.start);
  }
  return {
    clipCount: s.entries.length,
    keptDurationSec: known ? kept : null,
    names: s.entries.map((e) => e.name),
    format: s.format ?? null,
    outputKind: s.outputKind ?? null,
    easyQuality: s.easyQuality ?? null,
    easyScreen: s.easyScreen ?? null,
    uiMode: s.uiMode ?? null,
    savedAt: s.savedAt,
    interrupted: s.interrupted === true,
  };
}

/**
 * Where Resume should land. Old sessions (no metadata) default to the
 * caller's current mode/format screen; a saved focused clip reopens only
 * on the Edit screen and only if that entry actually restored.
 */
export function resolveResumeLanding(
  s: SavedSession,
  restoredCount: number,
  defaults: { uiMode: SessionUiMode } = { uiMode: 'simple' },
): { uiMode: SessionUiMode; easyScreen: SessionEasyScreen; focusedIndex: number | null } {
  const uiMode = s.uiMode ?? defaults.uiMode;
  let easyScreen: SessionEasyScreen = s.easyScreen ?? (restoredCount > 0 ? 'edit' : 'add');
  if (restoredCount === 0) easyScreen = 'add';
  else if (easyScreen === 'format') easyScreen = 'add';
  const focusedIndex =
    uiMode === 'simple' &&
    easyScreen === 'edit' &&
    s.focusedIndex !== null &&
    s.focusedIndex !== undefined &&
    s.focusedIndex < s.entries.length
      ? s.focusedIndex
      : null;
  return { uiMode, easyScreen, focusedIndex };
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
