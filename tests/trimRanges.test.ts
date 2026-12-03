import { describe, expect, it } from 'vitest';
import {
  expandClipRanges,
  getRanges,
  isTrimmed,
  keptDuration,
  normalizeRanges,
  setRanges,
  suggestNextRange,
} from '../src/trimRanges';
import { makeClip } from './helpers';

describe('trimRanges', () => {
  it('treats an untrimmed clip as one full range', () => {
    const c = makeClip({ durationSec: 60 });
    expect(getRanges(c)).toEqual([{ start: 0, end: 60 }]);
    expect(isTrimmed(c)).toBe(false);
    expect(keptDuration(c)).toBe(60);
  });

  it('normalizes: clamps, sorts, merges overlaps, drops tiny parts', () => {
    expect(
      normalizeRanges(
        [
          { start: 40, end: 70 },
          { start: -5, end: 10 },
          { start: 8, end: 15 },
          { start: 30, end: 30.05 },
        ],
        60,
      ),
    ).toEqual([
      { start: 0, end: 15 },
      { start: 40, end: 60 },
    ]);
    expect(normalizeRanges([], 60)).toEqual([{ start: 0, end: 60 }]);
  });

  it('stores the first part in trimStart/trimEnd and the rest in extraRanges', () => {
    const c = makeClip({ durationSec: 60 });
    setRanges(c, [
      { start: 30, end: 40 },
      { start: 5, end: 10 },
    ]);
    expect([c.trimStart, c.trimEnd]).toEqual([5, 10]);
    expect(c.extraRanges).toEqual([{ start: 30, end: 40 }]);
    expect(keptDuration(c)).toBe(15);
    expect(isTrimmed(c)).toBe(true);

    setRanges(c, [{ start: 0, end: 60 }]);
    expect(c.extraRanges).toBeUndefined();
    expect(isTrimmed(c)).toBe(false);
  });

  it('expands multi-part clips into ordered single-range clips for the engine', () => {
    const a = makeClip({ id: 'a', durationSec: 60 });
    const b = makeClip({ id: 'b', durationSec: 20 });
    setRanges(a, [
      { start: 0, end: 5 },
      { start: 20, end: 25 },
      { start: 50, end: 60 },
    ]);
    const out = expandClipRanges([a, b]);
    expect(out.map((c) => [c.id, c.trimStart, c.trimEnd])).toEqual([
      ['a#1', 0, 5],
      ['a#2', 20, 25],
      ['a#3', 50, 60],
      ['b', 0, 20],
    ]);
    expect(out.every((c) => c.extraRanges === undefined)).toBe(true);
    expect(out[0].file).toBe(a.file);
  });

  it('suggests the next 10 s after the last part, or the gap at the start', () => {
    const c = makeClip({ durationSec: 60 });
    setRanges(c, [{ start: 0, end: 20 }]);
    expect(suggestNextRange(c)).toEqual({ start: 20, end: 30 });
    setRanges(c, [{ start: 15, end: 60 }]);
    expect(suggestNextRange(c)).toEqual({ start: 0, end: 15 });
    setRanges(c, [{ start: 0, end: 60 }]);
    expect(suggestNextRange(c)).toBeNull();
  });
});
