import { describe, expect, it } from 'vitest';
import {
  clipTrimmedDuration,
  escapeHtml,
  fmtDuration,
  fmtSize,
  fmtTimestampInput,
  isClipTrimmed,
  parseTimestampInput,
  successSheetCopy,
} from '../src/ui/format';
import { makeClip } from './helpers';

describe('fmtDuration', () => {
  it('formats hh:mm:ss and rounds', () => {
    expect(fmtDuration(0)).toBe('00:00:00');
    expect(fmtDuration(59.6)).toBe('00:01:00');
    expect(fmtDuration(2 * 3600 + 5 * 60 + 7)).toBe('02:05:07');
  });
  it('treats negative and NaN as zero', () => {
    expect(fmtDuration(-5)).toBe('00:00:00');
    expect(fmtDuration(Number.NaN)).toBe('00:00:00');
  });
});

describe('fmtTimestampInput / parseTimestampInput', () => {
  it('formats tenths only when present', () => {
    expect(fmtTimestampInput(65)).toBe('00:01:05');
    expect(fmtTimestampInput(65.5)).toBe('00:01:05.5');
  });
  it('parses seconds, mm:ss and hh:mm:ss', () => {
    expect(parseTimestampInput('90', 0)).toBe(90);
    expect(parseTimestampInput('12.5', 0)).toBe(12.5);
    expect(parseTimestampInput('01:30', 0)).toBe(90);
    expect(parseTimestampInput('01:00:05.5', 0)).toBe(3605.5);
  });
  it('falls back on empty or invalid input', () => {
    expect(parseTimestampInput('  ', 7)).toBe(7);
    expect(parseTimestampInput('abc', 7)).toBe(7);
    expect(parseTimestampInput('1:2:3:4', 7)).toBe(7);
    expect(parseTimestampInput('-1:00', 7)).toBe(7);
  });
  it('round-trips formatted values', () => {
    for (const sec of [0, 1, 59, 61.5, 3599, 7322.3]) {
      expect(parseTimestampInput(fmtTimestampInput(sec), -1)).toBeCloseTo(sec, 1);
    }
  });
});

describe('fmtSize', () => {
  it('uses MB below 1 GB and GB above', () => {
    expect(fmtSize(0)).toBe('0 MB');
    expect(fmtSize(5 * 1024 ** 2)).toBe('5.0 MB');
    expect(fmtSize(2.5 * 1024 ** 3)).toBe('2.50 GB');
  });
});

describe('trim helpers', () => {
  it('computes trimmed duration and detects trimming', () => {
    const c = makeClip({ durationSec: 100, trimStart: 0, trimEnd: 100 });
    expect(clipTrimmedDuration(c)).toBe(100);
    expect(isClipTrimmed(c)).toBe(false);
    const t = makeClip({ durationSec: 100, trimStart: 10, trimEnd: 90 });
    expect(clipTrimmedDuration(t)).toBe(80);
    expect(isClipTrimmed(t)).toBe(true);
  });
});

describe('escapeHtml', () => {
  it('escapes HTML-significant characters in file names', () => {
    expect(escapeHtml(`<img src=x onerror="alert('x')">&.mp4`)).toBe(
      '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;.mp4',
    );
  });
});

describe('successSheetCopy', () => {
  it('video download points at the Downloads folder', () => {
    expect(
      successSheetCopy({ audioOnly: false, fileName: 'clipjoin.mp4', bytes: 5 * 1024 ** 2, savedVia: 'download' }),
    ).toEqual({
      title: 'Your video is ready',
      fileLine: 'clipjoin.mp4 · 5.0 MB',
      message: 'Check your Downloads folder.',
    });
  });
  it('audio saved via picker never claims a location', () => {
    const copy = successSheetCopy({
      audioOnly: true,
      fileName: 'song.m4a',
      bytes: 2 * 1024 ** 2,
      savedVia: 'picker',
    });
    expect(copy.title).toBe('Your audio is ready');
    expect(copy.fileLine).toBe('song.m4a · 2.0 MB');
    expect(copy.message).toBe('Saved — check the place you chose.');
  });
});
