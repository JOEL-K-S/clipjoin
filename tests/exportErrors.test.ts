import { describe, expect, it } from 'vitest';
import {
  GopTimestampGuard,
  classifyExportError,
  classifyPinSaveError,
  isGopTimestampError,
  storageQuotaDecision,
} from '../src/engine/exportErrors';

describe('GopTimestampGuard (issue #29)', () => {
  it('leaves a healthy B-frame GOP sequence untouched', () => {
    const guard = new GopTimestampGuard();
    // Decode order: key first, then B-frames with earlier presentation times.
    const out = [
      guard.next(0, true),
      guard.next(0.08, false),
      guard.next(0.04, false),
      guard.next(0.12, false),
      guard.next(0.16, true),
      guard.next(0.24, false),
      guard.next(0.2, false),
    ];
    expect(out).toEqual([0, 0.08, 0.04, 0.12, 0.16, 0.24, 0.2]);
    expect(guard.shiftedGops).toBe(0);
  });

  it('shifts a GOP whose key packet steps before the previous GOP maximum', () => {
    const guard = new GopTimestampGuard();
    // Previous GOP largest timestamp 7.2; next key arrives at 7.18 (the
    // exact shape of the reported failure).
    guard.next(7.12, true);
    guard.next(7.2, false);
    guard.next(7.16, false);
    const key = guard.next(7.18, true);
    expect(key).toBeCloseTo(7.2);
    // Relative offsets inside the shifted GOP are preserved.
    expect(guard.next(7.26, false)).toBeCloseTo(7.28);
    expect(guard.next(7.22, false)).toBeCloseTo(7.24);
    expect(guard.shiftedGops).toBe(1);
  });

  it('never lets a later GOP step backwards after an earlier shift', () => {
    const guard = new GopTimestampGuard();
    const seq: Array<[number, boolean]> = [
      [0, true],
      [0.1, false],
      [0.05, true], // steps back: shifted to 0.1
      [0.12, false], // adjusted 0.17
      [0.15, true], // raw ahead of raw max, behind adjusted max 0.17
      [0.2, false],
    ];
    const out = seq.map(([ts, key]) => guard.next(ts, key));
    expect(out[2]).toBeCloseTo(0.1);
    expect(out[3]).toBeCloseTo(0.17);
    expect(out[4]).toBeCloseTo(0.17);
    expect(out[5]).toBeCloseTo(0.22);
    // Every GOP start is >= every earlier packet timestamp.
    expect(Math.min(out[4], out[5])).toBeGreaterThanOrEqual(Math.max(...out.slice(0, 4)) - 1e-9);
  });

  it('handles packets before the first key packet', () => {
    const guard = new GopTimestampGuard();
    expect(guard.next(0.04, false)).toBe(0.04);
    expect(guard.next(0.02, true)).toBeCloseTo(0.04);
  });
});

describe('classifyExportError', () => {
  it('classifies quota failures (#22) with a plain message', () => {
    const err = new DOMException(
      'The operation failed because it would cause the application to exceed its storage quota.',
      'QuotaExceededError',
    );
    const classified = classifyExportError(err);
    expect(classified.kind).toBe('quota');
    expect(classified.retryable).toBe(true);
    expect(classified.friendlyMessage).toMatch(/Not enough storage space/);
    expect(classified.friendlyMessage).not.toMatch(/QuotaExceededError/);
  });

  it('classifies save-file write failures (#27)', () => {
    const err = new Error(
      'An attempt was made to write to a file or directory which could not be modified due to the state of the underlying filesystem.',
    );
    const classified = classifyExportError(err);
    expect(classified.kind).toBe('write');
    expect(classified.friendlyMessage).toMatch(/different save place/);
  });

  it('classifies decoder failures (#21) and names the codec', () => {
    const classified = classifyExportError(
      new Error('[Video Decode] clip (avc1.640028): Decoder failure'),
      { codec: 'avc1.640028' },
    );
    expect(classified.kind).toBe('decoder');
    expect(classified.friendlyMessage).toContain('avc1.640028');
    expect(classified.friendlyMessage).toMatch(/software decoder/);
  });

  it('keeps already-plain app errors and hides raw DOMExceptions', () => {
    expect(classifyExportError(new Error('Please add a video first.')).friendlyMessage).toBe(
      'Please add a video first.',
    );
    const raw = classifyExportError(new DOMException('weird platform text', 'InvalidStateError'));
    expect(raw.kind).toBe('other');
    expect(raw.friendlyMessage).not.toContain('weird platform text');
  });

  it('recognizes the GOP timestamp error', () => {
    expect(
      isGopTimestampError(
        new Error(
          'Timestamps cannot be smaller than the largest timestamp of the previous GOP. Got 7.18s, but largest timestamp is 7.2s.',
        ),
      ),
    ).toBe(true);
    expect(isGopTimestampError(new Error('something else'))).toBe(false);
  });
});

describe('storageQuotaDecision (issue #22)', () => {
  const GB = 1024 ** 3;
  it('never blocks a picker file, whatever the browser quota', () => {
    expect(
      storageQuotaDecision({
        estimatedBytes: 10 * GB,
        quota: 1 * GB,
        usage: 0.9 * GB,
        target: 'picker-file',
      }).ok,
    ).toBe(true);
  });

  it('blocks browser-storage exports that cannot fit, with headroom', () => {
    const decision = storageQuotaDecision({
      estimatedBytes: 2 * GB,
      quota: 3 * GB,
      usage: 1.5 * GB,
      target: 'browser-storage',
    });
    expect(decision.ok).toBe(false);
    expect(decision.freeBytes).toBeCloseTo(1.5 * GB);
    expect(decision.message).toMatch(/Not enough free browser storage/);
  });

  it('allows exports that fit and unknown quotas', () => {
    expect(
      storageQuotaDecision({
        estimatedBytes: 1 * GB,
        quota: 4 * GB,
        usage: 1 * GB,
        target: 'memory-download',
      }).ok,
    ).toBe(true);
    expect(storageQuotaDecision({ estimatedBytes: 99 * GB, target: 'browser-storage' }).ok).toBe(
      true,
    );
    expect(
      storageQuotaDecision({
        estimatedBytes: 99 * GB,
        quota: 0,
        usage: 0,
        target: 'browser-storage',
      }).ok,
    ).toBe(true);
  });
});

describe('classifyPinSaveError (issue #20)', () => {
  it('names quota as the reason, not transient', () => {
    const classified = classifyPinSaveError(
      new DOMException('quota', 'QuotaExceededError'),
      'intro',
    );
    expect(classified.reason).toBe('quota');
    expect(classified.transient).toBe(false);
    expect(classified.friendlyMessage).toMatch(/Not enough browser storage to save this intro/);
  });

  it('names private/blocked storage', () => {
    const classified = classifyPinSaveError(
      new DOMException('denied', 'SecurityError'),
      'outro',
    );
    expect(classified.reason).toBe('private-or-blocked');
    expect(classified.friendlyMessage).toMatch(/private\/incognito/);
  });

  it('marks aborts and blocked transactions transient for one retry', () => {
    expect(classifyPinSaveError(new DOMException('x', 'AbortError'), 'intro').transient).toBe(true);
    expect(
      classifyPinSaveError(new DOMException('x', 'InvalidStateError'), 'intro').transient,
    ).toBe(true);
  });

  it('keeps the 180 MB guidance', () => {
    const classified = classifyPinSaveError(
      new Error('Without File System Access handles, only files under 180 MB can be pinned.'),
      'intro',
    );
    expect(classified.reason).toBe('too-large');
    expect(classified.friendlyMessage).toContain('180 MB');
  });
});
