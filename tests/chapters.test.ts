import { describe, expect, it } from 'vitest';
import {
  buildChapters,
  fmtChapterTime,
  formatYouTubeChapters,
  youTubeChapterWarnings,
} from '../src/chapters';
import { makeClip } from './helpers';

describe('chapters', () => {
  const intro = makeClip({ id: 'i', name: 'intro.mp4' });
  const main = makeClip({ id: 'm', name: 'my_lecture-week1.mp4' });
  const outro = makeClip({ id: 'o', name: 'outro.mp4' });

  it('formats m:ss and h:mm:ss', () => {
    expect(fmtChapterTime(0, false)).toBe('0:00');
    expect(fmtChapterTime(75.9, false)).toBe('1:15');
    expect(fmtChapterTime(4445, false)).toBe('1:14:05');
    expect(fmtChapterTime(18, true)).toBe('0:00:18');
  });

  it('builds one chapter per queue clip from real segment starts, merging trim parts', () => {
    const chapters = buildChapters(
      [intro, main, outro],
      [
        { clipId: 'i', startSec: 0.02, endSec: 18 },
        { clipId: 'm#1', startSec: 18, endSec: 600 },
        { clipId: 'm#2', startSec: 600, endSec: 4445 },
        { clipId: 'o', startSec: 4445, endSec: 4460 },
      ],
    );
    expect(chapters).toEqual([
      { title: 'Intro', startSec: 0 },
      { title: 'my lecture week1', startSec: 18 },
      { title: 'Outro', startSec: 4445 },
    ]);
    expect(formatYouTubeChapters(chapters)).toBe('0:00:00 Intro\n0:00:18 my lecture week1\n1:14:05 Outro');
    expect(youTubeChapterWarnings(chapters, 4460)).toEqual([]);
  });

  it('warns when YouTube would ignore the chapters', () => {
    const chapters = buildChapters(
      [intro, main],
      [
        { clipId: 'i', startSec: 0, endSec: 5 },
        { clipId: 'm', startSec: 5, endSec: 60 },
      ],
    );
    const warnings = youTubeChapterWarnings(chapters, 60);
    expect(warnings.join(' ')).toMatch(/at least 3/);
    expect(warnings.join(' ')).toMatch(/shorter than 10 s/);
  });
});
