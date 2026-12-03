import type { ClipMetadata, MixSegment } from './types';

export interface Chapter {
  title: string;
  startSec: number;
}

export interface ChapterRole {
  clipId: string;
  label: string;
}

/** Format seconds as YouTube-style timestamps: m:ss, or h:mm:ss once past an hour. */
export function fmtChapterTime(sec: number, forceHours: boolean): string {
  const total = Math.max(0, Math.floor(sec + 1e-6));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  if (h > 0 || forceHours) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

/** Chapter title for a queue clip: its role (Intro/Outro) or its file name without extension. */
export function chapterTitle(clip: ClipMetadata, index: number, total: number): string {
  if (total >= 3 && index === 0) return 'Intro';
  if (total >= 3 && index === total - 1) return 'Outro';
  return (
    clip.name
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .trim() || `Part ${index + 1}`
  );
}

/**
 * Build one chapter per queue clip from the real output segments the engine reports.
 * Trim parts of the same clip (ids "<id>#k") share that clip's chapter.
 */
export function buildChapters(queue: ClipMetadata[], segments: MixSegment[]): Chapter[] {
  const chapters: Chapter[] = [];
  queue.forEach((clip, index) => {
    const own = segments.filter((s) => s.clipId === clip.id || s.clipId.startsWith(`${clip.id}#`));
    if (own.length === 0) return;
    const startSec = Math.min(...own.map((s) => s.startSec));
    chapters.push({ title: chapterTitle(clip, index, queue.length), startSec });
  });
  chapters.sort((a, b) => a.startSec - b.startSec);
  if (chapters.length > 0) chapters[0].startSec = 0;
  return chapters;
}

/** Copy-pasteable block for a YouTube description. */
export function formatYouTubeChapters(chapters: Chapter[]): string {
  const lastStart = chapters.length ? chapters[chapters.length - 1].startSec : 0;
  const forceHours = lastStart >= 3600;
  return chapters.map((c) => `${fmtChapterTime(c.startSec, forceHours)} ${c.title}`).join('\n');
}

/** YouTube only shows chapters with ≥3 entries, the first at 0:00, each ≥10 s long. */
export function youTubeChapterWarnings(chapters: Chapter[], totalSec: number): string[] {
  const warnings: string[] = [];
  if (chapters.length < 3) warnings.push('YouTube needs at least 3 chapters to show them.');
  chapters.forEach((c, i) => {
    const end = i + 1 < chapters.length ? chapters[i + 1].startSec : totalSec;
    if (end - c.startSec < 10) warnings.push(`"${c.title}" is shorter than 10 s, which YouTube requires.`);
  });
  return warnings;
}
