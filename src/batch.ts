import type { ClipMetadata } from './types';

/** One output of a batch: the saved intro and outro around one main video. */
export interface BatchJob {
  main: ClipMetadata;
  clips: ClipMetadata[];
}

/**
 * Build one job per main video. Intro and outro are copied with fresh ids per job so
 * trims, chapters and telemetry never mix up two jobs that share the same file.
 */
export function buildBatchJobs(
  mains: ClipMetadata[],
  intro: ClipMetadata | null,
  outro: ClipMetadata | null,
): BatchJob[] {
  return mains.map((main, k) => {
    const clips: ClipMetadata[] = [];
    if (intro) clips.push({ ...intro, id: `${intro.id}@${k}` });
    clips.push(main);
    if (outro) clips.push({ ...outro, id: `${outro.id}@${k}` });
    return { main, clips };
  });
}

/**
 * Make `name` unique among `taken` (case-insensitive, like Windows and macOS folders) by
 * adding " (2)", " (3)" … before the extension. Adds the result to `taken`.
 */
export function uniqueFileName(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${stem} (${n})${ext}`;
  taken.add(candidate.toLowerCase());
  return candidate;
}

export interface BatchOutcome {
  name: string;
  ok: boolean;
  message?: string;
}

/** One-line summary for the progress sheet. */
export function summarizeBatch(outcomes: BatchOutcome[], cancelled: boolean): string {
  const ok = outcomes.filter((o) => o.ok).length;
  const base = `${ok} of ${outcomes.length} video${outcomes.length === 1 ? '' : 's'} saved`;
  return cancelled ? `Batch cancelled · ${base}` : `Batch done · ${base}`;
}
