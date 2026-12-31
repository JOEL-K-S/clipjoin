import { describe, expect, it } from 'vitest';
import { POST, errorFingerprint, neutralize, safeEqual } from '../api/log';

describe('api/log helpers', () => {
  it('neutralize strips markdown/HTML and breaks mentions', () => {
    const out = neutralize('`boom` <b>@everyone</b> [link](http://x) *x*');
    expect(out).not.toMatch(/[`<>[\]*]/);
    expect(out).toContain('@​everyone');
  });

  it('neutralize truncates and handles empty input', () => {
    expect(neutralize('a'.repeat(500), 10)).toHaveLength(10);
    expect(neutralize(null)).toBe('');
  });

  it('safeEqual compares exactly', () => {
    expect(safeEqual('secret-token', 'secret-token')).toBe(true);
    expect(safeEqual('secret-token', 'secret-tokem')).toBe(false);
    expect(safeEqual('secret', 'secret-token')).toBe(false);
    expect(safeEqual('', 'x')).toBe(false);
  });

  it('errorFingerprint ignores numbers and hex ids but not the error text', () => {
    const a = errorFingerprint('mix_error', { name: 'Error', message: 'frame 123 failed at 0xdeadbeef01' });
    const b = errorFingerprint('mix_error', { name: 'Error', message: 'frame 456 failed at 0xcafebabe02' });
    const c = errorFingerprint('mix_error', { name: 'Error', message: 'decoder closed' });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('POST /api/log privacy', () => {
  it('stores only the error report — no IP, geo, UA, referer or session', async () => {
    const { vi } = await import('vitest');
    const logged: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
    try {
      const res = await POST(
        new Request('https://clipjoin.example/api/log', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/120.0',
            'x-forwarded-for': '203.0.113.9',
            'x-vercel-ip-country': 'IN',
            'x-vercel-ip-city': 'Kochi',
            referer: 'https://clipjoin.example/?ref=secret',
          },
          body: JSON.stringify({
            event: 'mix_error',
            level: 'error',
            sessionId: 'session-abc',
            clientTime: '2026-12-31T00:00:00Z',
            appVersion: '1.0.0',
            build: '2026-12-31-abc1234',
            browserClass: 'Chrome Android',
            context: { uiMode: 'easy', fileName: 'Wedding Highlights.mp4', gpu: 'RTX 4070' },
            timings: { elapsedMs: 1200 },
            error: {
              name: 'Error',
              message: 'decode failed for Wedding Highlights.mp4 in /home/joel/Videos',
              source: 'mixVideos',
            },
            occurrences: 3,
          }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.ok).toBe(true);
      expect(body).not.toHaveProperty('ip');
      expect(body).not.toHaveProperty('geo');

      expect(logged).toHaveLength(1);
      const stored = logged[0];
      for (const personal of [
        '203.0.113.9',
        'Kochi',
        'Pixel 8',
        'session-abc',
        'Wedding Highlights',
        '/home/joel',
        'RTX 4070',
        'ref=secret',
      ]) {
        expect(stored).not.toContain(personal);
      }
      expect(stored).toContain('mix_error');
      expect(stored).toContain('Chrome Android');
      expect(stored).toContain('\"occurrences\":3');
    } finally {
      spy.mockRestore();
    }
  });

  it('filters non-error levels and bots without echoing network details', async () => {
    const res = await POST(
      new Request('https://clipjoin.example/api/log', {
        method: 'POST',
        headers: { 'user-agent': 'HeadlessChrome bot', 'x-forwarded-for': '203.0.113.9' },
        body: JSON.stringify({ event: 'mix_error', level: 'error', error: { message: 'x' } }),
      }),
    );
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.filtered).toBe(true);
    expect(body).not.toHaveProperty('ip');
  });
});
