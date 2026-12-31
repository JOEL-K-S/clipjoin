import { describe, expect, it } from 'vitest';
import {
  buildErrorReport,
  coarseBrowserClass,
  enqueueErrorReport,
  isQueueItemDue,
  nextRetryDelayMs,
  scrubErrorText,
  sendOutcome,
  whitelistContext,
  whitelistTimings,
  type QueuedErrorReport,
} from '../src/errorReport';

describe('scrubErrorText', () => {
  it('removes known titles, audio/video file names and folder paths', () => {
    const msg =
      'Failed to decode "Wedding Highlights Final.mp4" at C:\\Users\\Joel\\Videos\\Wedding Highlights Final.mp4 ' +
      'and /storage/emulated/0/Music/Mom Voice Note.m4a plus loose song.mp3 and clip.mkv';
    const out = scrubErrorText(msg, ['Wedding Highlights Final.mp4', 'Wedding Highlights Final']);
    expect(out).not.toContain('Wedding');
    expect(out).not.toContain('Joel');
    expect(out).not.toContain('Mom Voice Note');
    expect(out).not.toContain('song.mp3');
    expect(out).not.toContain('clip.mkv');
    expect(out).toContain('<file>');
  });

  it('removes unix home paths, file:// URLs, query strings and tokens', () => {
    const msg =
      'open /home/priya/Desktop/Birthday Reel.mov failed; file:///Users/priya/Movies/Reel.mov; ' +
      'fetch https://cdn.example.com/v/Reel.mp4?token=abcdef0123456789abcdef0123456789 failed; ' +
      'id 0123456789abcdef0123456789abcdef';
    const out = scrubErrorText(msg);
    expect(out).not.toContain('priya');
    expect(out).not.toContain('Birthday');
    expect(out).not.toContain('token=');
    expect(out).not.toContain('0123456789abcdef0123456789abcdef');
  });

  it('keeps app asset stack frames readable', () => {
    const stack =
      'at run (https://clipjoin-video.vercel.app/assets/index-abc123.js:1:2345)\nat mixer.ts:10:4';
    expect(scrubErrorText(stack)).toBe(stack);
  });
});

describe('coarseBrowserClass', () => {
  it('reduces UA strings to browser + OS only', () => {
    expect(
      coarseBrowserClass(
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
      ),
    ).toBe('Chrome Android');
    expect(
      coarseBrowserClass('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1'),
    ).toBe('Safari iOS');
    expect(coarseBrowserClass('Mozilla/5.0 (Windows NT 10.0) Firefox/121.0')).toBe(
      'Firefox Windows',
    );
    expect(coarseBrowserClass(null)).toBe('Unknown browser Unknown OS');
  });
});

describe('whitelists', () => {
  it('keeps codec/container/counts, buckets sizes, drops personal/free-form keys', () => {
    const out = whitelistContext({
      uiMode: 'easy',
      screen: 'preview',
      audioCodec: 'ec-3',
      container: 'mkv',
      clipCount: 3,
      width: 3840,
      height: 2160,
      fileName: 'Wedding.mp4',
      gpu: 'NVIDIA GeForce RTX 4070',
      viewport: '393x873',
      fileSize: 3 * 1024 * 1024 * 1024,
      durationSec: 5400,
      reasons: ['#1 Wedding: fps'],
      nested: { name: 'x' },
    });
    expect(out).toEqual({
      uiMode: 'easy',
      screen: 'preview',
      audioCodec: 'ec-3',
      container: 'mkv',
      clipCount: 3,
      width: 3840,
      height: 2160,
      fileSizeBucket: '>2GB',
      durationBucket: '>1h',
    });
  });

  it('timings keep numeric values with plain keys only', () => {
    expect(whitelistTimings({ elapsedMs: 1234.56, label: 'x', 'bad key': 1, nan: NaN })).toEqual({
      elapsedMs: 1234.56,
    });
  });
});

describe('buildErrorReport', () => {
  it('produces only the privacy-tight shape', () => {
    const report = buildErrorReport({
      event: 'mix_error',
      appVersion: '1.0.0',
      build: '2026-12-31-abc1234',
      browserClass: 'Chrome Android',
      context: { uiMode: 'easy', fileName: 'Secret Title.mp4' },
      timings: { elapsedMs: 42 },
      error: { name: 'Error', message: 'boom in Secret Title.mp4', source: 'mixVideos' },
      occurrences: 2,
    });
    expect(Object.keys(report).sort()).toEqual(
      ['appVersion', 'browserClass', 'build', 'context', 'error', 'event', 'level', 'occurrences', 'timings'].sort(),
    );
    expect(JSON.stringify(report)).not.toContain('Secret Title');
    expect(report.occurrences).toBe(2);
  });

  it('normalizes hostile event names', () => {
    expect(buildErrorReport({ event: 'x"; DROP', error: { message: 'm' } }).event).toBe(
      'unknown_error',
    );
  });
});

describe('offline queue helpers', () => {
  const report = (message: string) =>
    buildErrorReport({ event: 'mix_error', error: { name: 'Error', message } });

  it('dedupes by fingerprint and bumps occurrences', () => {
    let queue: QueuedErrorReport[] = [];
    queue = enqueueErrorReport(queue, report('frame 1 failed'), 1000);
    queue = enqueueErrorReport(queue, report('frame 2 failed'), 2000);
    expect(queue).toHaveLength(1);
    expect(queue[0].report.occurrences).toBe(2);
  });

  it('caps the queue, dropping oldest first', () => {
    let queue: QueuedErrorReport[] = [];
    for (let i = 0; i < 5; i++) {
      queue = enqueueErrorReport(queue, report(`distinct failure ${'abcdef'[i]}`), i, 3);
    }
    expect(queue).toHaveLength(3);
    expect(queue[0].queuedAt).toBe(2);
  });

  it('backoff grows and caps; due check honours nextAttemptAt', () => {
    expect(nextRetryDelayMs(0)).toBe(30_000);
    expect(nextRetryDelayMs(1)).toBe(60_000);
    expect(nextRetryDelayMs(20)).toBe(30 * 60 * 1000);
    const item: QueuedErrorReport = {
      fingerprint: 'x',
      report: report('boom'),
      queuedAt: 0,
      attempts: 1,
      nextAttemptAt: 5000,
    };
    expect(isQueueItemDue(item, 4999)).toBe(false);
    expect(isQueueItemDue(item, 5000)).toBe(true);
  });

  it('send outcomes: 2xx sent, 429/5xx/network retry, other 4xx drop', () => {
    expect(sendOutcome(200)).toBe('sent');
    expect(sendOutcome(429)).toBe('retry');
    expect(sendOutcome(503)).toBe('retry');
    expect(sendOutcome(null)).toBe('retry');
    expect(sendOutcome(413)).toBe('drop');
    expect(sendOutcome(400)).toBe('drop');
  });
});
