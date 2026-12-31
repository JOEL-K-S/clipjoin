import { describe, expect, it } from 'vitest';
import {
  clampDraggedTime,
  dimmedSpans,
  dragRangeBounds,
  pointerXToTime,
  scaleDragDeltaSec,
  timeToPercent,
} from '../src/ui/trimTimeline';

describe('trimTimeline helpers', () => {
  it('maps timestamps to clamped track percentages', () => {
    expect(timeToPercent(0, 100)).toBe(0);
    expect(timeToPercent(25, 100)).toBe(25);
    expect(timeToPercent(150, 100)).toBe(100);
    expect(timeToPercent(-5, 100)).toBe(0);
    expect(timeToPercent(10, 0)).toBe(0);
  });

  it('converts track pointer X coordinates to clamped tenths of a second', () => {
    expect(pointerXToTime(100, 100, 400, 120)).toBe(0);
    expect(pointerXToTime(300, 100, 400, 120)).toBe(60);
    expect(pointerXToTime(600, 100, 400, 120)).toBe(120);
    expect(pointerXToTime(50, 100, 400, 120)).toBe(0);
  });

  it('keeps multi-part handle drags non-overlapping and above minimum length', () => {
    const parts = [
      { start: 5, end: 20 },
      { start: 30, end: 50 },
    ];
    expect(dragRangeBounds(parts, 0, 100)).toEqual({ minStart: 0, maxEnd: 30 });
    expect(dragRangeBounds(parts, 1, 100)).toEqual({ minStart: 20, maxEnd: 100 });

    // Moving Part 1 end past Part 2 start clamps at Part 2 start.
    expect(clampDraggedTime(parts, 0, 'end', 42, 100)[0].end).toBe(30);
    // Moving Part 2 start before Part 1 end clamps at Part 1 end.
    expect(clampDraggedTime(parts, 1, 'start', 10, 100)[1].start).toBe(20);
    // Shrinking a part keeps at least MIN_RANGE_SEC (0.1s).
    expect(clampDraggedTime(parts, 0, 'start', 25, 100)[0].start).toBe(19.9);
    expect(clampDraggedTime(parts, 1, 'end', 25, 100)[1].end).toBe(30.1);
  });

  it('dims everything outside the kept ranges, FCP style', () => {
    expect(dimmedSpans([{ start: 0, end: 100 }], 100)).toEqual([]);
    expect(dimmedSpans([{ start: 10, end: 80 }], 100)).toEqual([
      [0, 10],
      [80, 100],
    ]);
    expect(
      dimmedSpans(
        [
          { start: 5, end: 20 },
          { start: 30, end: 50 },
        ],
        60,
      ),
    ).toEqual([
      [0, 5],
      [20, 30],
      [50, 60],
    ]);
    expect(dimmedSpans([], 60)).toEqual([[0, 60]]);
  });

  it('scales pixel drag delta 10x finer when Shift is held', () => {
    expect(scaleDragDeltaSec(50, 500, 1000, false)).toBeCloseTo(100);
    expect(scaleDragDeltaSec(50, 500, 1000, true)).toBeCloseTo(10);
  });
});
