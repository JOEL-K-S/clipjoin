import { describe, expect, it } from 'vitest';
import { redactForServer, registerSensitiveName } from '../src/telemetry';

describe('redactForServer', () => {
  registerSensitiveName('My Holiday Trip.mp4');

  it('removes registered file names, base names and file-like strings', () => {
    const out = redactForServer({
      error: { name: 'Error', message: '[decode] My Holiday Trip.mp4 failed; also other.mov' },
      context: { reasons: ['#1 My Holiday Trip: fps'] },
    });
    expect(out.error.name).toBe('Error');
    expect(out.error.message).toBe('[decode] <file> failed; also <file>');
    expect(out.context.reasons).toEqual(['#1 <file>: fps']);
  });

  it('drops file-name keys entirely and keeps other values', () => {
    const out = redactForServer({ clipName: 'x.mp4', referenceName: 'y', fileSize: 10, ok: true, n: null });
    expect(out).toEqual({ fileSize: 10, ok: true, n: null });
  });

  it('does not mangle stack traces that reference .js/.ts source files', () => {
    const stack = 'at run (https://clipjoin-video.vercel.app/assets/index-abc.js:1:2)\nat mixer.ts:10:4';
    expect(redactForServer(stack)).toBe(stack);
  });
});

describe('diagnostics switch', () => {
  it('only sends error logs to /api/log, keeps info/warn local, and respects switch', async () => {
    const { vi } = await import('vitest');
    const { logEvent, logError, getLogs, setServerDiagnosticsEnabled, isServerDiagnosticsEnabled } = await import(
      '../src/telemetry'
    );
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('navigator', { onLine: true, webdriver: false });
    try {
      expect(isServerDiagnosticsEnabled()).toBe(true);
      await logEvent({ event: 'encode_done' });
      await logEvent({ event: 'mix_cancelled', level: 'warn' });
      expect(fetchMock).toHaveBeenCalledTimes(0);

      await logError('mix_error', new Error('boom'), 'mixVideos');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      setServerDiagnosticsEnabled(false);
      await logError('mix_error_off', new Error('ignored'), 'mixVideos');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(getLogs()[0].event).toBe('mix_error_off');

      setServerDiagnosticsEnabled(true);
      await logError('mix_error_back_on', new Error('sent'), 'mixVideos');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('defaults to off when the browser sends Global Privacy Control', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    vi.stubGlobal('navigator', { onLine: true, globalPrivacyControl: true });
    try {
      const t = await import('../src/telemetry');
      expect(t.isServerDiagnosticsEnabled()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('offline error queue', () => {
  it('queues errors while offline and flushes when back online', async () => {
    const { vi } = await import('vitest');
    vi.resetModules();
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    const nav = { onLine: false, webdriver: false, userAgent: 'Chrome Android' };
    vi.stubGlobal('navigator', nav);
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const t = await import('../src/telemetry');
      await t.logError('mix_error', new Error('offline boom in My Trip.mp4'), 'mixVideos');
      expect(fetchMock).toHaveBeenCalledTimes(0);
      expect(t.getQueuedErrorCount()).toBe(1);

      nav.onLine = true;
      await t.flushErrorQueue();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(t.getQueuedErrorCount()).toBe(0);

      const sentBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as Record<string, unknown>;
      expect(sentBody).not.toHaveProperty('sessionId');
      expect(JSON.stringify(sentBody)).not.toContain('My Trip');
      expect(sentBody.browserClass).toBe('Unknown browser Android');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
