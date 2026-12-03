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
  it('sends by default, and stops sending when switched off (still logs locally)', async () => {
    const { vi } = await import('vitest');
    const { logEvent, getLogs, setServerDiagnosticsEnabled, isServerDiagnosticsEnabled } = await import(
      '../src/telemetry'
    );
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('navigator', { onLine: true, webdriver: false });
    try {
      expect(isServerDiagnosticsEnabled()).toBe(true);
      await logEvent({ event: 'probe_on' });
      expect(fetchMock).toHaveBeenCalledTimes(1);

      setServerDiagnosticsEnabled(false);
      await logEvent({ event: 'probe_off' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(getLogs()[0].event).toBe('probe_off');

      setServerDiagnosticsEnabled(true);
      await logEvent({ event: 'probe_back_on' });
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
