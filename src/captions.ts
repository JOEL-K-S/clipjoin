import { getRanges } from './trimRanges';
import type { CaptionCue, ClipMetadata, MixSegment, TrimRange } from './types';

export const CAPTION_SAMPLE_RATE = 16_000;
export const MIN_CUE_DURATION_SEC = 0.05;

export interface CaptionModelOption {
  id: string;
  label: string;
  sizeHint: string;
  multilingual: boolean;
}

export const CAPTION_MODELS: CaptionModelOption[] = [
  {
    id: 'Xenova/whisper-tiny.en',
    label: 'Whisper Tiny (English)',
    sizeHint: '~40 MB cached on first use',
    multilingual: false,
  },
  {
    id: 'Xenova/whisper-tiny',
    label: 'Whisper Tiny (Multilingual)',
    sizeHint: '~45 MB cached on first use',
    multilingual: true,
  },
  {
    id: 'Xenova/whisper-base.en',
    label: 'Whisper Base (English, accurate)',
    sizeHint: '~75 MB cached on first use',
    multilingual: false,
  },
];

export const DEFAULT_CAPTION_MODEL = CAPTION_MODELS[0].id;

export interface AsrChunk {
  text: string;
  timestamp: [number | null, number | null];
}

let fallbackIdCounter = 0;

export function nextCueId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  fallbackIdCounter += 1;
  return `cue_${Date.now().toString(36)}_${fallbackIdCounter}`;
}

/** Normalize cue text so WebVTT double-newline delimiters and cue arrows cannot break parsing. */
export function sanitizeCueText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/-->/g, '->')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join('\n')
    .trim();
}

function splitMillis(sec: number): { hh: number; mm: number; ss: number; ms: number } {
  const totalMs = Math.max(0, Math.round(sec * 1000));
  const hh = Math.floor(totalMs / 3_600_000);
  const mm = Math.floor((totalMs % 3_600_000) / 60_000);
  const ss = Math.floor((totalMs % 60_000) / 1000);
  const ms = totalMs % 1000;
  return { hh, mm, ss, ms };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function pad3(n: number): string {
  return String(n).padStart(3, '0');
}

/** Format seconds as WebVTT timestamp `HH:MM:SS.mmm` (required by Mediabunny SubtitleParser). */
export function formatVttTimestamp(sec: number): string {
  const { hh, mm, ss, ms } = splitMillis(sec);
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}.${pad3(ms)}`;
}

/** Format seconds as SubRip timestamp `HH:MM:SS,mmm`. */
export function formatSrtTimestamp(sec: number): string {
  const { hh, mm, ss, ms } = splitMillis(sec);
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)},${pad3(ms)}`;
}

/** Format seconds concisely for inline time inputs (`M:SS.mmm` or `H:MM:SS.mmm`). */
export function formatEditableTimestamp(sec: number): string {
  const { hh, mm, ss, ms } = splitMillis(sec);
  const frac = pad3(ms);
  if (hh > 0) return `${hh}:${pad2(mm)}:${pad2(ss)}.${frac}`;
  return `${mm}:${pad2(ss)}.${frac}`;
}

/**
 * Parse timestamps in WebVTT/SRT/editable notation (`HH:MM:SS.mmm`, `MM:SS,mmm`, `SS.mmm`, or `42.5`).
 * Returns null if the string is not a valid non-negative timestamp.
 */
export function parseTimestamp(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  if (!cleaned) return null;

  if (/^\d+(?:\.\d+)?$/.test(cleaned)) {
    const val = Number(cleaned);
    return Number.isFinite(val) && val >= 0 ? val : null;
  }

  const parts = cleaned.split(':');
  if (parts.length < 2 || parts.length > 3) return null;

  const secPart = Number(parts[parts.length - 1]);
  const minPart = Number(parts[parts.length - 2]);
  const hourPart = parts.length === 3 ? Number(parts[0]) : 0;

  if (
    !Number.isFinite(secPart) ||
    !Number.isFinite(minPart) ||
    !Number.isFinite(hourPart) ||
    secPart < 0 ||
    secPart >= 60 ||
    minPart < 0 ||
    (parts.length === 3 && minPart >= 60) ||
    hourPart < 0
  ) {
    return null;
  }
  return hourPart * 3600 + minPart * 60 + secPart;
}

/**
 * Clean, clamp, sort, and enforce monotonic non-decreasing cue start times.
 * Drops empty cues and cues shorter than `MIN_CUE_DURATION_SEC`.
 */
export function normalizeCues(cues: CaptionCue[], maxDurationSec?: number): CaptionCue[] {
  const ceiling = typeof maxDurationSec === 'number' && Number.isFinite(maxDurationSec)
    ? Math.max(0, maxDurationSec)
    : Infinity;

  const cleaned: CaptionCue[] = [];
  for (const cue of cues) {
    const text = sanitizeCueText(cue.text);
    if (!text) continue;
    const rawStart = Number.isFinite(cue.startSec) ? cue.startSec : 0;
    const rawEnd = Number.isFinite(cue.endSec) ? cue.endSec : rawStart;
    const startSec = Math.min(Math.max(0, rawStart), ceiling);
    const endSec = Math.min(Math.max(startSec, rawEnd), ceiling);
    if (endSec - startSec < MIN_CUE_DURATION_SEC) continue;
    cleaned.push({
      id: cue.id || nextCueId(),
      startSec,
      endSec,
      text,
    });
  }

  cleaned.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

  let prevStart = 0;
  return cleaned.map((cue) => {
    const startSec = Math.max(cue.startSec, prevStart);
    const endSec = Math.max(cue.endSec, startSec + MIN_CUE_DURATION_SEC);
    prevStart = startSec;
    return {
      ...cue,
      startSec,
      endSec: Math.min(endSec, ceiling === Infinity ? endSec : Math.max(startSec + MIN_CUE_DURATION_SEC, ceiling)),
    };
  });
}

/** Format cues as a single WebVTT cue block sequence (without `WEBVTT\n\n` header). */
export function formatVttCueBlocks(cues: CaptionCue[]): string {
  const normalized = normalizeCues(cues);
  if (normalized.length === 0) return '';
  return normalized
    .map((cue) => `${formatVttTimestamp(cue.startSec)} --> ${formatVttTimestamp(cue.endSec)}\n${cue.text}\n\n`)
    .join('');
}

/** Export cues as a valid WebVTT document. */
export function formatVtt(cues: CaptionCue[]): string {
  const blocks = formatVttCueBlocks(cues);
  return blocks ? `WEBVTT\n\n${blocks}` : 'WEBVTT\n\n';
}

/** Export cues as a valid SubRip (`.srt`) document. */
export function formatSrt(cues: CaptionCue[]): string {
  const normalized = normalizeCues(cues);
  if (normalized.length === 0) return '';
  return (
    normalized
      .map((cue, index) => `${index + 1}\n${formatSrtTimestamp(cue.startSec)} --> ${formatSrtTimestamp(cue.endSec)}\n${cue.text}`)
      .join('\n\n') + '\n'
  );
}

const CUE_TIMING_LINE_RE =
  /^((?:\d{1,}:)?\d{2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d{1,}:)?\d{2}:\d{2}[.,]\d{1,3})(?:\s+(.*))?$/;

function stripInlineTags(text: string): string {
  // Remove simple WebVTT/SRT styling tags such as <i>, <b>, <c.color>, <00:01.000> while keeping text.
  return text.replace(/<\/?(?:c(?:\.[^>]*)?|v(?:\s+[^>]*)?|i|b|u|ruby|rt|lang(?:\s+[^>]*)?|font(?:\s+[^>]*)?)>/gi, '').replace(/<\d{2,}:\d{2}(?::\d{2})?\.\d{3}>/g, '');
}

function parseBlockSubtitleFormat(raw: string): CaptionCue[] {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = text.split(/\n{2,}/);
  const cues: CaptionCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l, idx, arr) => !(idx === 0 && l.trim() === '') && !(idx === arr.length - 1 && l.trim() === ''));

    if (lines.length === 0) continue;
    const head = lines[0].trim();
    if (head.startsWith('WEBVTT') || head.startsWith('NOTE') || head.startsWith('STYLE') || head.startsWith('REGION')) {
      continue;
    }

    let timingLineIndex = -1;
    let timingMatch: RegExpExecArray | null = null;
    for (let i = 0; i < Math.min(lines.length, 3); i++) {
      const m = CUE_TIMING_LINE_RE.exec(lines[i].trim());
      if (m) {
        timingLineIndex = i;
        timingMatch = m;
        break;
      }
    }
    if (!timingMatch || timingLineIndex < 0) continue;

    const startSec = parseTimestamp(timingMatch[1]);
    const endSec = parseTimestamp(timingMatch[2]);
    if (startSec === null || endSec === null) continue;

    const body = sanitizeCueText(stripInlineTags(lines.slice(timingLineIndex + 1).join('\n')));
    if (!body) continue;

    cues.push({
      id: nextCueId(),
      startSec,
      endSec: Math.max(endSec, startSec + MIN_CUE_DURATION_SEC),
      text: body,
    });
  }

  return normalizeCues(cues);
}

/** Parse WebVTT (`.vtt`) text into normalized `CaptionCue[]`. */
export function parseVtt(raw: string): CaptionCue[] {
  return parseBlockSubtitleFormat(raw);
}

/** Parse SubRip (`.srt`) text into normalized `CaptionCue[]`. */
export function parseSrt(raw: string): CaptionCue[] {
  return parseBlockSubtitleFormat(raw);
}

/** Auto-detect WebVTT or SRT text and parse into normalized `CaptionCue[]`. */
export function parseSubtitles(raw: string): CaptionCue[] {
  return parseBlockSubtitleFormat(raw);
}

/**
 * Convert raw ASR chunks returned against concatenated kept-trim audio back into
 * source-clip coordinates across `ranges`.
 */
export function asrChunksToCues(chunks: AsrChunk[], ranges: TrimRange[], fallbackText?: string): CaptionCue[] {
  const safeRanges = ranges.length > 0 ? ranges : [{ start: 0, end: Infinity }];
  const offsets: Array<{ concatStart: number; concatEnd: number; clipStart: number; clipEnd: number }> = [];
  let cursor = 0;
  for (const r of safeRanges) {
    const dur = Math.max(0, r.end - r.start);
    if (dur <= 0) continue;
    offsets.push({
      concatStart: cursor,
      concatEnd: cursor + dur,
      clipStart: r.start,
      clipEnd: r.end,
    });
    cursor += dur;
  }

  if (offsets.length === 0) return [];
  const totalConcatDur = cursor;

  const workingChunks: AsrChunk[] =
    chunks.length > 0
      ? chunks
      : fallbackText && sanitizeCueText(fallbackText)
        ? [{ text: fallbackText, timestamp: [0, Math.min(totalConcatDur, 5)] }]
        : [];

  const result: CaptionCue[] = [];
  for (const chunk of workingChunks) {
    const text = sanitizeCueText(chunk.text);
    if (!text) continue;
    const rawStart = chunk.timestamp[0] ?? 0;
    const rawEnd = chunk.timestamp[1] ?? Math.min(totalConcatDur, rawStart + 4);
    const cStart = Math.max(0, Math.min(totalConcatDur, rawStart));
    const cEnd = Math.max(cStart, Math.min(totalConcatDur, rawEnd));
    if (cEnd - cStart < MIN_CUE_DURATION_SEC) continue;

    // Collect every kept trim range this ASR chunk overlaps.
    const overlapping = offsets.filter((o) => cEnd > o.concatStart && cStart < o.concatEnd);
    if (overlapping.length === 0) continue;

    if (overlapping.length === 1) {
      const o = overlapping[0];
      const localStart = Math.max(0, cStart - o.concatStart);
      const localEnd = Math.min(o.concatEnd - o.concatStart, cEnd - o.concatStart);
      if (localEnd - localStart >= MIN_CUE_DURATION_SEC) {
        result.push({
          id: nextCueId(),
          startSec: o.clipStart + localStart,
          endSec: o.clipStart + localEnd,
          text,
        });
      }
      continue;
    }

    // Chunk spans multiple kept ranges; split words proportionally across the slices.
    const words = text.split(/\s+/).filter(Boolean);
    const totalOverlapDur = overlapping.reduce(
      (sum, o) => sum + Math.max(0, Math.min(cEnd, o.concatEnd) - Math.max(cStart, o.concatStart)),
      0,
    );
    let wordIdx = 0;
    overlapping.forEach((o, sliceIdx) => {
      const sStart = Math.max(cStart, o.concatStart);
      const sEnd = Math.min(cEnd, o.concatEnd);
      const sDur = sEnd - sStart;
      if (sDur < MIN_CUE_DURATION_SEC) return;

      const sliceWordCount =
        sliceIdx === overlapping.length - 1
          ? words.length - wordIdx
          : Math.round((sDur / Math.max(0.001, totalOverlapDur)) * words.length);
      const sliceWords = words.slice(wordIdx, wordIdx + sliceWordCount);
      wordIdx += sliceWordCount;
      const sliceText = sliceWords.join(' ').trim();
      if (!sliceText) return;

      result.push({
        id: nextCueId(),
        startSec: o.clipStart + (sStart - o.concatStart),
        endSec: o.clipStart + (sEnd - o.concatStart),
        text: sliceText,
      });
    });
  }

  return normalizeCues(result);
}

interface ClipRangeTarget {
  segmentId: string;
  clip: ClipMetadata;
  range: TrimRange;
}

function listRangeTargets(clips: ClipMetadata[]): ClipRangeTarget[] {
  const targets: ClipRangeTarget[] = [];
  for (const clip of clips) {
    const ranges = getRanges(clip);
    if (ranges.length === 1) {
      targets.push({ segmentId: clip.id, clip, range: ranges[0] });
    } else {
      ranges.forEach((range, index) => {
        targets.push({ segmentId: `${clip.id}#${index + 1}`, clip, range });
      });
    }
  }
  return targets;
}

/**
 * Map a single clip's kept-range captions onto a known output time range `[seg.startSec, seg.endSec]`.
 * Used both while streaming cues into Mediabunny and after export when `MixSegment[]` settles.
 */
export function remapClipSegmentCaptions(
  cues: CaptionCue[] | undefined,
  range: TrimRange,
  seg: Pick<MixSegment, 'startSec' | 'endSec'>,
  minOutputStartSec = 0,
): CaptionCue[] {
  if (!cues || cues.length === 0) return [];
  const rangeDur = Math.max(0, range.end - range.start);
  const segDur = Math.max(0, seg.endSec - seg.startSec);
  // If keyframe snapping extended the start slightly earlier, anchor relative to the trimmed end;
  // otherwise anchor directly from seg.startSec - range.start.
  const shift = segDur > rangeDur + 0.05 ? seg.endSec - range.end : seg.startSec - range.start;

  const mapped: CaptionCue[] = [];
  let cursor = Math.max(0, minOutputStartSec);
  for (const cue of normalizeCues(cues)) {
    const overlapStart = Math.max(cue.startSec, range.start);
    const overlapEnd = Math.min(cue.endSec, range.end);
    if (overlapEnd - overlapStart < MIN_CUE_DURATION_SEC) continue;

    const rawOutStart = Math.max(seg.startSec, overlapStart + shift, cursor);
    const rawOutEnd = Math.min(seg.endSec, overlapEnd + shift);
    if (rawOutEnd - rawOutStart < MIN_CUE_DURATION_SEC) continue;

    cursor = rawOutStart;
    mapped.push({
      id: cue.id,
      startSec: rawOutStart,
      endSec: rawOutEnd,
      text: cue.text,
    });
  }
  return mapped;
}

/**
 * Remap all clip captions across the joined output timeline.
 * When `segments` is supplied (from `MixResult.segments`), uses the exact engine offsets;
 * otherwise computes sequential offsets directly from kept trim ranges.
 */
export function remapCaptionsForMix(clips: ClipMetadata[], segments?: MixSegment[]): CaptionCue[] {
  const targets = listRangeTargets(clips);
  const targetById = new Map(targets.map((t) => [t.segmentId, t]));

  const resolvedSegments: Array<{ target: ClipRangeTarget; seg: Pick<MixSegment, 'startSec' | 'endSec'> }> = [];
  if (segments && segments.length > 0) {
    for (const seg of segments) {
      const target = targetById.get(seg.clipId);
      if (target) resolvedSegments.push({ target, seg });
    }
  } else {
    let cursor = 0;
    for (const target of targets) {
      const dur = Math.max(0, target.range.end - target.range.start);
      resolvedSegments.push({ target, seg: { startSec: cursor, endSec: cursor + dur } });
      cursor += dur;
    }
  }

  const out: CaptionCue[] = [];
  let minStart = 0;
  for (const { target, seg } of resolvedSegments) {
    const cues = remapClipSegmentCaptions(target.clip.captions, target.range, seg, minStart);
    if (cues.length > 0) {
      minStart = cues[cues.length - 1].startSec;
      out.push(...cues);
    }
  }
  return normalizeCues(out);
}

/** True when at least one clip has a non-empty caption overlapping any kept trim range. */
export function hasAnyMixCaptions(clips: ClipMetadata[]): boolean {
  for (const clip of clips) {
    if (!clip.captions || clip.captions.length === 0) continue;
    const ranges = getRanges(clip);
    for (const cue of clip.captions) {
      if (!sanitizeCueText(cue.text)) continue;
      for (const r of ranges) {
        if (Math.min(cue.endSec, r.end) - Math.max(cue.startSec, r.start) >= MIN_CUE_DURATION_SEC) {
          return true;
        }
      }
    }
  }
  return false;
}

/** Split one cue into two sequential cues at `splitAtSec` (defaulting to midpoint). */
export function splitCue(cues: CaptionCue[], cueId: string, splitAtSec?: number): CaptionCue[] {
  const index = cues.findIndex((c) => c.id === cueId);
  if (index < 0) return cues;
  const target = cues[index];
  const duration = target.endSec - target.startSec;
  if (duration < MIN_CUE_DURATION_SEC * 2) return cues;

  const cut =
    typeof splitAtSec === 'number' && Number.isFinite(splitAtSec)
      ? Math.min(Math.max(splitAtSec, target.startSec + MIN_CUE_DURATION_SEC), target.endSec - MIN_CUE_DURATION_SEC)
      : target.startSec + duration / 2;

  const words = sanitizeCueText(target.text).split(/\s+/).filter(Boolean);
  let leftText = target.text;
  let rightText = target.text;
  if (words.length >= 2) {
    const ratio = (cut - target.startSec) / duration;
    const splitWordIdx = Math.max(1, Math.min(words.length - 1, Math.round(words.length * ratio)));
    leftText = words.slice(0, splitWordIdx).join(' ');
    rightText = words.slice(splitWordIdx).join(' ');
  }

  const next = [...cues];
  next.splice(
    index,
    1,
    { id: target.id, startSec: target.startSec, endSec: cut, text: leftText },
    { id: nextCueId(), startSec: cut, endSec: target.endSec, text: rightText },
  );
  return normalizeCues(next);
}

/** Merge cue `cueId` with the cue immediately following it. */
export function mergeCueWithNext(cues: CaptionCue[], cueId: string): CaptionCue[] {
  const index = cues.findIndex((c) => c.id === cueId);
  if (index < 0 || index >= cues.length - 1) return cues;
  const current = cues[index];
  const following = cues[index + 1];
  const mergedText = [sanitizeCueText(current.text), sanitizeCueText(following.text)].filter(Boolean).join(' ');
  const next = [...cues];
  next.splice(index, 2, {
    id: current.id,
    startSec: Math.min(current.startSec, following.startSec),
    endSec: Math.max(current.endSec, following.endSec),
    text: mergedText,
  });
  return normalizeCues(next);
}

/** Return the index of the cue covering `timeSec`, or `-1`. */
export function findActiveCueIndex(cues: CaptionCue[], timeSec: number): number {
  for (let i = 0; i < cues.length; i++) {
    if (timeSec >= cues[i].startSec && timeSec < cues[i].endSec) return i;
  }
  return -1;
}
