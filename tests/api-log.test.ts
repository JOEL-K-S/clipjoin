import { describe, expect, it } from 'vitest';
import { errorFingerprint, neutralize, safeEqual } from '../api/log';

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
