import { describe, expect, it } from 'vitest';
import { initialPlayTime, peakExceedsClipLimit, stepTrimPlayback } from '../src/ui/audioPreview';

describe('audioPreview helpers', () => {
  const parts = [
    { start: 10, end: 20 },
    { start: 35, end: 50 },
  ];

  it('picks sensible start positions from trim cursor and wraps at end', () => {
    expect(initialPlayTime(0, parts)).toBe(10);
    expect(initialPlayTime(14, parts)).toBe(14);
    expect(initialPlayTime(25, parts)).toBe(35);
    expect(initialPlayTime(50, parts)).toBe(10);
  });

  it('skips dropped trim gaps during playback and stops at the final end', () => {
    expect(stepTrimPlayback(5, parts)).toEqual({ jumpTo: 10 });
    expect(stepTrimPlayback(15, parts)).toBeNull();
    expect(stepTrimPlayback(20, parts)).toEqual({ jumpTo: 35 });
    expect(stepTrimPlayback(42, parts)).toBeNull();
    expect(stepTrimPlayback(50, parts)).toBe('end');
  });

  it('detects full-scale post-gain peaks cleanly', () => {
    expect(peakExceedsClipLimit(new Float32Array([0.1, -0.5, 0.95]))).toBe(false);
    expect(peakExceedsClipLimit(new Float32Array([0.1, 1.05, 0.2]))).toBe(true);
    expect(peakExceedsClipLimit(new Float32Array([-0.995, 0.2]))).toBe(true);
  });
});
