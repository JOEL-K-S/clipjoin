import { describe, expect, it } from 'vitest';
import { fadeFactor, inFadeZone } from '../src/engine/fade';

describe('fadeFactor', () => {
  it('ramps up, holds, and ramps down', () => {
    expect(fadeFactor(0, 10, 1)).toBe(0);
    expect(fadeFactor(0.5, 10, 1)).toBeCloseTo(0.5);
    expect(fadeFactor(5, 10, 1)).toBe(1);
    expect(fadeFactor(9.75, 10, 1)).toBeCloseTo(0.25);
    expect(fadeFactor(10, 10, 1)).toBe(0);
  });

  it('shortens fades on clips shorter than two fades', () => {
    expect(fadeFactor(0.5, 1, 1)).toBe(1);
    expect(fadeFactor(0.25, 1, 1)).toBeCloseTo(0.5);
  });

  it('is a no-op when off', () => {
    expect(fadeFactor(0, 10, 0)).toBe(1);
  });
});

describe('inFadeZone', () => {
  it('flags spans touching either ramp', () => {
    expect(inFadeZone(0, 0.02, 10, 0.5)).toBe(true);
    expect(inFadeZone(5, 5.02, 10, 0.5)).toBe(false);
    expect(inFadeZone(9.49, 9.6, 10, 0.5)).toBe(true);
    expect(inFadeZone(0, 1, 10, 0)).toBe(false);
  });
});
