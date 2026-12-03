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
