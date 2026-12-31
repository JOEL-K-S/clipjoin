import { describe, expect, it } from 'vitest';
import {
  effectiveClipDuration,
  exactResolutionForTarget,
  makeEven,
  resolveTargetFps,
  resolveTargetResolution,
  throwIfAborted,
} from '../src/engine/common';
import { makeClip } from './helpers';

describe('engine/common', () => {
  it('makeEven rounds up to an even number', () => {
    expect(makeEven(1079)).toBe(1080);
    expect(makeEven(1080)).toBe(1080);
    expect(makeEven(719.4)).toBe(720);
  });

  it('resolves target resolution presets and falls back to the reference', () => {
    const ref = makeClip({ width: 1279, height: 721 });
    expect(resolveTargetResolution(ref, '720p')).toEqual({ width: 1280, height: 720 });
    expect(resolveTargetResolution(ref, 'auto')).toEqual({ width: 1280, height: 722 });
    expect(resolveTargetResolution(makeClip({ width: null, height: null }), 'auto')).toEqual({
      width: 1920,
      height: 1080,
    });
  });

  it('resolves Easy Portrait/Landscape to exact dimensions regardless of the reference', () => {
    const ref = makeClip({ width: 640, height: 480 });
    expect(resolveTargetResolution(ref, 'portrait-1080')).toEqual({ width: 1080, height: 1920 });
    expect(resolveTargetResolution(ref, 'landscape-1080')).toEqual({ width: 1920, height: 1080 });
    expect(exactResolutionForTarget('portrait-1080')).toEqual({ width: 1080, height: 1920 });
    expect(exactResolutionForTarget('landscape-1080')).toEqual({ width: 1920, height: 1080 });
    expect(resolveTargetResolution(ref, 'portrait-4k')).toEqual({ width: 2160, height: 3840 });
    expect(resolveTargetResolution(ref, 'landscape-4k')).toEqual({ width: 3840, height: 2160 });
    expect(exactResolutionForTarget('portrait-1440')).toEqual({ width: 1440, height: 2560 });
    expect(exactResolutionForTarget('landscape-1440')).toEqual({ width: 2560, height: 1440 });
    expect(exactResolutionForTarget('portrait-4k')).toEqual({ width: 2160, height: 3840 });
    expect(exactResolutionForTarget('landscape-4k')).toEqual({ width: 3840, height: 2160 });
    expect(exactResolutionForTarget('1080p')).toBeNull();
    expect(exactResolutionForTarget('auto')).toBeNull();
  });

  it('resolves target fps', () => {
    const ref = makeClip({ fps: 29.97 });
    expect(resolveTargetFps(ref, 'vfr')).toBeNull();
    expect(resolveTargetFps(ref, '60')).toBe(60);
    expect(resolveTargetFps(ref, 'match')).toBe(29.97);
    expect(resolveTargetFps(makeClip({ fps: 240 }), 'match')).toBe(120);
    expect(resolveTargetFps(makeClip({ fps: null }), 'match')).toBe(30);
  });

  it('computes effective trimmed duration with a small floor', () => {
    expect(effectiveClipDuration(makeClip({ durationSec: 100, trimStart: 10, trimEnd: 40 }))).toBe(30);
    expect(effectiveClipDuration(makeClip({ durationSec: 100, trimStart: 0, trimEnd: 0 }))).toBe(100);
    expect(effectiveClipDuration(makeClip({ durationSec: 100, trimStart: 50, trimEnd: 50 }))).toBe(0.05);
  });

  it('throwIfAborted throws an AbortError only when aborted', () => {
    const ctrl = new AbortController();
    expect(() => throwIfAborted(ctrl.signal)).not.toThrow();
    ctrl.abort();
    expect(() => throwIfAborted(ctrl.signal)).toThrow(expect.objectContaining({ name: 'AbortError' }));
  });
});
