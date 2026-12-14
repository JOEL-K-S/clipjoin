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

describe('createAudioPreviewController lifecycle', () => {
  class FakeEl {
    style: Record<string, string> = {};
    parentElement: FakeEl | null = null;
    currentTime = 0;
    duration = 60;
    readyState = 1;
    paused = true;
    private attrs = new Map<string, string>();
    private listeners = new Map<string, (() => void)[]>();
    set src(v: string) {
      this.attrs.set('src', v);
    }
    getAttribute = (k: string) => this.attrs.get(k) ?? null;
    removeAttribute = (k: string) => void this.attrs.delete(k);
    addEventListener = (n: string, f: () => void) => {
      this.listeners.set(n, [...(this.listeners.get(n) ?? []), f]);
    };
    removeEventListener = () => {};
    appendChild = (c: FakeEl) => {
      c.parentElement = this;
    };
    load = () => {};
    pause = () => {
      this.paused = true;
    };
    play = async () => {
      this.paused = false;
    };
  }

  async function setup() {
    const { vi } = await import('vitest');
    const el = new FakeEl();
    const body = new FakeEl();
    vi.stubGlobal('document', { createElement: () => el, body });
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} });
    const node = () => ({ connect: () => {}, gain: { setValueAtTime: () => {}, setTargetAtTime: () => {} }, fftSize: 1024 });
    vi.stubGlobal('window', {
      AudioContext: class {
        state = 'running';
        currentTime = 0;
        destination = {};
        createMediaElementSource = node;
        createGain = node;
        createAnalyser = node;
      },
    });
    const { createAudioPreviewController } = await import('../src/ui/audioPreview');
    const states: string[] = [];
    const ctl = createAudioPreviewController({
      onTimeUpdate: () => {},
      onStateChange: (s) => states.push(`${s.clipId}:${s.status}`),
    });
    const clip = (id: string, hasAudio = true) =>
      ({ id, file: {} as File, hasAudio, durationSec: 60, trimStart: 0, trimEnd: 60 }) as never;
    return { ctl, el, body, states, clip, vi };
  }

  it('plays silent clips, pauses without unloading, and releases on stop', async () => {
    const { ctl, el, states, clip, vi } = await setup();
    await ctl.togglePlay(clip('a', false), 5);
    expect(states.at(-1)).toBe('a:playing');
    ctl.pause();
    expect(states.at(-1)).toBe('a:paused');
    expect(el.getAttribute('src')).toBe('blob:x');
    ctl.stop();
    expect(states.at(-1)).toBe('null:idle');
    expect(el.getAttribute('src')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('ignores a stale load when another clip takes over', async () => {
    const { ctl, states, clip, vi } = await setup();
    const first = ctl.togglePlay(clip('a'), 0);
    const second = ctl.togglePlay(clip('b'), 0);
    await Promise.all([first, second]);
    expect(states.filter((s) => s.endsWith(':playing'))).toEqual(['b:playing']);
    vi.unstubAllGlobals();
  });
});
