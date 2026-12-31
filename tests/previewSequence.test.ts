import { describe, expect, it } from 'vitest';
import {
  buildPreviewSequence,
  previewElapsedAt,
  previewSegmentAtTime,
  previewSegmentProgress,
  previewTotalDuration,
} from '../src/previewSequence';
import { setRanges } from '../src/trimRanges';
import { makeClip } from './helpers';

describe('buildPreviewSequence', () => {
  it('plays clips in order, only the kept ranges, part by part', () => {
    const intro = makeClip({ id: 'intro', name: 'intro.mp4', durationSec: 10 });
    setRanges(intro, [{ start: 2, end: 5 }]);
    const main = makeClip({ id: 'main', name: 'main.mp4', durationSec: 60 });
    setRanges(main, [
      { start: 0, end: 10 },
      { start: 30, end: 45 },
    ]);
    const outro = makeClip({ id: 'outro', name: 'outro.mp4', durationSec: 8 });

    const segments = buildPreviewSequence([intro, main, outro]);

    expect(segments.map((s) => [s.clipId, s.partIndex, s.start, s.end, s.offset])).toEqual([
      ['intro', 0, 2, 5, 0],
      ['main', 0, 0, 10, 3],
      ['main', 1, 30, 45, 13],
      ['outro', 0, 0, 8, 28],
    ]);
    expect(previewTotalDuration(segments)).toBe(36);
  });

  it('works for a single trimmed video', () => {
    const only = makeClip({ id: 'only', durationSec: 30 });
    setRanges(only, [{ start: 5, end: 12 }]);
    const segments = buildPreviewSequence([only]);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ start: 5, end: 12, duration: 7, offset: 0 });
  });

  it('clamps ranges to the clip and drops empty parts', () => {
    const clip = makeClip({ id: 'a', durationSec: 10, trimStart: -2, trimEnd: 99 });
    const segments = buildPreviewSequence([clip]);
    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ start: 0, end: 10 });
    expect(buildPreviewSequence([])).toEqual([]);
    expect(previewTotalDuration([])).toBe(0);
  });

  it('applies per-clip volume: mute and silence are 0, gain clamps to 1', () => {
    const muted = makeClip({ id: 'm', audioMuted: true });
    const silent = makeClip({ id: 's', hasAudio: false });
    const quiet = makeClip({ id: 'q', audioGainDb: -6 });
    const loud = makeClip({ id: 'l', audioGainDb: 12 });
    const segments = buildPreviewSequence([muted, silent, quiet, loud]);
    expect(segments[0].volume).toBe(0);
    expect(segments[1].volume).toBe(0);
    expect(segments[2].volume).toBeCloseTo(0.501, 3);
    expect(segments[3].volume).toBe(1);
  });
});

describe('preview position helpers', () => {
  const a = makeClip({ id: 'a', durationSec: 10 });
  const b = makeClip({ id: 'b', durationSec: 20 });
  setRanges(b, [{ start: 5, end: 15 }]);
  const segments = buildPreviewSequence([a, b]);

  it('maps source time to finished-video elapsed, clamped to the segment', () => {
    expect(previewElapsedAt(segments, 0, 4)).toBe(4);
    expect(previewElapsedAt(segments, 1, 9)).toBe(14);
    expect(previewElapsedAt(segments, 1, 0)).toBe(10);
    expect(previewElapsedAt(segments, 1, 99)).toBe(20);
    expect(previewElapsedAt(segments, 99, 0)).toBe(20);
  });

  it('reports segment progress between 0 and 1', () => {
    expect(previewSegmentProgress(segments[1], 5)).toBe(0);
    expect(previewSegmentProgress(segments[1], 10)).toBe(0.5);
    expect(previewSegmentProgress(segments[1], 15)).toBe(1);
    expect(previewSegmentProgress(segments[1], 99)).toBe(1);
  });

  it('maps a seeker position back to segment + source time, clamped', () => {
    expect(previewSegmentAtTime(segments, 0)).toEqual({ index: 0, sourceTime: 0 });
    expect(previewSegmentAtTime(segments, 4)).toEqual({ index: 0, sourceTime: 4 });
    // Boundary belongs to the next segment.
    expect(previewSegmentAtTime(segments, 10)).toEqual({ index: 1, sourceTime: 5 });
    expect(previewSegmentAtTime(segments, 14)).toEqual({ index: 1, sourceTime: 9 });
    expect(previewSegmentAtTime(segments, 99)).toEqual({ index: 1, sourceTime: 15 });
    expect(previewSegmentAtTime(segments, -5)).toEqual({ index: 0, sourceTime: 0 });
    expect(previewSegmentAtTime([], 3)).toBeNull();
  });
});
