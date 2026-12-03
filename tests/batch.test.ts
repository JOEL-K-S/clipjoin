import { describe, expect, it } from 'vitest';
import { buildBatchJobs, summarizeBatch, uniqueFileName } from '../src/batch';
import { makeClip } from './helpers';

describe('buildBatchJobs', () => {
  const intro = makeClip({ id: 'intro', name: 'intro.mp4' });
  const outro = makeClip({ id: 'outro', name: 'outro.mp4' });
  const mains = [makeClip({ id: 'a', name: 'a.mp4' }), makeClip({ id: 'b', name: 'b.mp4' })];

  it('wraps every main video with the intro and outro', () => {
    const jobs = buildBatchJobs(mains, intro, outro);
    expect(jobs.map((j) => j.clips.map((c) => c.name))).toEqual([
      ['intro.mp4', 'a.mp4', 'outro.mp4'],
      ['intro.mp4', 'b.mp4', 'outro.mp4'],
    ]);
  });

  it('gives shared clips a fresh id per job', () => {
    const ids = buildBatchJobs(mains, intro, outro).flatMap((j) => j.clips.map((c) => c.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('works with only an intro or only an outro', () => {
    expect(buildBatchJobs(mains, intro, null)[0].clips.map((c) => c.name)).toEqual(['intro.mp4', 'a.mp4']);
    expect(buildBatchJobs(mains, null, outro)[1].clips.map((c) => c.name)).toEqual(['b.mp4', 'outro.mp4']);
  });
});

describe('uniqueFileName', () => {
  it('numbers repeated names, ignoring case', () => {
    const taken = new Set<string>();
    expect(uniqueFileName('ep_mixed.mp4', taken)).toBe('ep_mixed.mp4');
    expect(uniqueFileName('EP_mixed.mp4', taken)).toBe('EP_mixed (2).mp4');
    expect(uniqueFileName('ep_mixed.mp4', taken)).toBe('ep_mixed (3).mp4');
    expect(uniqueFileName('noext', taken)).toBe('noext');
  });
});

describe('summarizeBatch', () => {
  it('counts saved files', () => {
    expect(
      summarizeBatch(
        [
          { name: 'a', ok: true },
          { name: 'b', ok: false },
        ],
        false,
      ),
    ).toBe('Batch done · 1 of 2 videos saved');
    expect(summarizeBatch([{ name: 'a', ok: true }], true)).toBe('Batch cancelled · 1 of 1 video saved');
  });
});
