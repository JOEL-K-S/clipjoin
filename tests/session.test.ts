import { describe, expect, it } from 'vitest';
import { applySessionTrim, describeSession, matchFilesToEntries, toSessionEntry } from '../src/session';
import { makeClip } from './helpers';

const fakeFile = (name: string, size: number) => ({ name, size, lastModified: 1 }) as File;

describe('session entries', () => {
  it('keeps trims and multi-part ranges', () => {
    const clip = makeClip({
      name: 'a.mp4',
      durationSec: 60,
      trimStart: 5,
      trimEnd: 10,
      extraRanges: [{ start: 20, end: 30 }],
      file: fakeFile('a.mp4', 1_000_000),
    });
    const entry = toSessionEntry(clip);
    expect(entry).toMatchObject({
      name: 'a.mp4',
      trimStart: 5,
      trimEnd: 10,
      extraRanges: [{ start: 20, end: 30 }],
    });
    const restored = applySessionTrim(makeClip({ durationSec: 60 }), entry);
    expect([restored.trimStart, restored.trimEnd, restored.extraRanges]).toEqual([
      5,
      10,
      [{ start: 20, end: 30 }],
    ]);
  });

  it('keeps per-clip audio gain and mute state across save/restore', () => {
    const clip = makeClip({
      name: 'loud.mp4',
      durationSec: 40,
      audioGainDb: -4.5,
      audioMuted: true,
      file: fakeFile('loud.mp4', 500_000),
    });
    const entry = toSessionEntry(clip);
    expect(entry).toMatchObject({ audioGainDb: -4.5, audioMuted: true });
    const restored = applySessionTrim(makeClip({ durationSec: 40 }), entry);
    expect(restored.audioGainDb).toBe(-4.5);
    expect(restored.audioMuted).toBe(true);
  });

  it('keeps captions across save/restore and clamps cues to clip duration', () => {
    const clip = makeClip({
      name: 'talk.mp4',
      durationSec: 40,
      captions: [
        { id: 'c1', startSec: 1, endSec: 5, text: 'Hello everyone' },
        { id: 'c2', startSec: 25, endSec: 32, text: 'Late cue' },
      ],
      file: fakeFile('talk.mp4', 500_000),
    });
    const entry = toSessionEntry(clip);
    expect(entry.captions).toHaveLength(2);
    const restored = applySessionTrim(makeClip({ durationSec: 20 }), entry);
    expect(restored.captions).toHaveLength(1);
    expect(restored.captions![0]).toMatchObject({ id: 'c1', startSec: 1, endSec: 5, text: 'Hello everyone' });
  });

  it('remembers the original file identity for a converted (Dolby-fixed) clip', () => {
    const clip = makeClip({
      name: 'movie (converted).mp4',
      sizeBytes: 900_000,
      sourceName: 'movie.mkv',
      sourceSizeBytes: 1_200_000,
      file: fakeFile('movie (converted).mp4', 900_000),
    });
    const entry = toSessionEntry(clip);
    // Resume asks the user to locate the original, which then matches.
    expect(entry).toMatchObject({ name: 'movie.mkv', sizeBytes: 1_200_000 });
    expect(entry.fileHandle).toBeUndefined();
    const original = fakeFile('movie.mkv', 1_200_000);
    expect(matchFilesToEntries([entry], [0], [original]).get(0)).toBe(original);
  });

  it('clamps trims to a clip that got shorter and drops parts past its end', () => {
    const entry = {
      name: 'a',
      sizeBytes: 1,
      lastModified: 0,
      trimStart: 5,
      trimEnd: 50,
      extraRanges: [{ start: 40, end: 45 }],
    };
    const restored = applySessionTrim(makeClip({ durationSec: 30 }), entry);
    expect([restored.trimStart, restored.trimEnd, restored.extraRanges]).toEqual([5, 30, undefined]);
  });
});

describe('matchFilesToEntries', () => {
  const entries = [
    { name: 'intro.mp4', sizeBytes: 10, lastModified: 0, trimStart: 0, trimEnd: 0 },
    { name: 'main.mp4', sizeBytes: 20, lastModified: 0, trimStart: 0, trimEnd: 0 },
    { name: 'intro.mp4', sizeBytes: 10, lastModified: 0, trimStart: 0, trimEnd: 0 },
  ];

  it('matches by name and size, and reuses a file for repeated clips', () => {
    const intro = fakeFile('intro.mp4', 10);
    const m = matchFilesToEntries(entries, [0, 1, 2], [intro, fakeFile('main.mp4', 99)]);
    expect([...m.keys()]).toEqual([0, 2]);
    expect(m.get(2)).toBe(intro);
  });
});

describe('describeSession', () => {
  it('says how many clips and how long ago', () => {
    const now = 1_000_000_000;
    const s = (mins: number, n: number) => ({
      savedAt: now - mins * 60000,
      entries: Array.from({ length: n }, () => entries0),
    });
    const entries0 = { name: 'a', sizeBytes: 1, lastModified: 0, trimStart: 0, trimEnd: 0 };
    expect(describeSession(s(0, 1), now)).toBe('1 clip, saved just now');
    expect(describeSession(s(5, 3), now)).toBe('3 clips, saved 5 min ago');
    expect(describeSession(s(180, 2), now)).toBe('2 clips, saved 3 h ago');
    expect(describeSession(s(60 * 48, 2), now)).toBe('2 clips, saved 2 d ago');
  });
});

describe('review fixes', () => {
  it('never restores an empty trim when the file got shorter', async () => {
    const { applySessionTrim } = await import('../src/session');
    const entry = { name: 'a', sizeBytes: 1, lastModified: 0, trimStart: 40, trimEnd: 50 };
    const r = applySessionTrim(makeClip({ durationSec: 30 }), entry);
    expect([r.trimStart, r.trimEnd]).toEqual([0, 30]);
    const withExtra = { ...entry, extraRanges: [{ start: 10, end: 20 }] };
    const r2 = applySessionTrim(makeClip({ durationSec: 30 }), {
      ...withExtra,
      trimStart: 29.98,
      trimEnd: 35,
    });
    expect([r2.trimStart, r2.trimEnd, r2.extraRanges]).toEqual([10, 20, undefined]);
  });

  it('merges located clips without dropping what the user changed meanwhile', async () => {
    const { mergeRestored } = await import('../src/session');
    const [a, b, c, d, x] = ['a', 'b', 'c', 'd', 'x'];
    // a and c restored, b and d missing; user added x and swapped a/c meanwhile
    const slots: Array<string | null> = [a, b, c, d];
    const shown = new Set([a, c]);
    // reordered by the user: located b goes before the first clip saved after it (c)
    expect(mergeRestored([c, a, x], slots, shown)).toEqual([b, c, a, d, x]);
    const out = mergeRestored([a, c, x], slots, shown);
    expect(out).toEqual([a, b, c, d, x]);
    // user removed c: it stays removed
    expect(mergeRestored([a, x], [a, b, c, null], new Set([a, c]))).toEqual([a, b, x]);
  });
});

describe('resume-or-new-project decision', () => {
  const now = 1_700_000_000_000;
  const entry = {
    name: 'a.mp4',
    sizeBytes: 10,
    lastModified: 1,
    durationSec: 60,
    trimStart: 5,
    trimEnd: 25,
    extraRanges: [{ start: 40, end: 50 }],
  };

  it('migrates an old-shape session and defaults metadata sensibly', async () => {
    const { sessionResumeDecision, summarizeSession, resolveResumeLanding } = await import(
      '../src/session'
    );
    const decision = sessionResumeDecision({ savedAt: now - 60_000, entries: [entry] }, now);
    expect(decision.kind).toBe('prompt');
    if (decision.kind !== 'prompt') return;
    expect(decision.session.version).toBe(2);
    expect(decision.session.format).toBeUndefined();
    expect(summarizeSession(decision.session)).toMatchObject({
      clipCount: 1,
      keptDurationSec: 30,
      names: ['a.mp4'],
      interrupted: false,
    });
    expect(resolveResumeLanding(decision.session, 1)).toEqual({
      uiMode: 'simple',
      easyScreen: 'edit',
      focusedIndex: null,
    });
  });

  it('keeps format, screen, focused clip, mode and interruption state', async () => {
    const { sessionResumeDecision, resolveResumeLanding } = await import('../src/session');
    const decision = sessionResumeDecision(
      {
        version: 2,
        savedAt: now - 1000,
        entries: [entry, { ...entry, name: 'b.mp4' }],
        format: 'portrait',
        outputKind: 'audio',
        audioFormat: 'm4a',
        easyQuality: 'original',
        easyScreen: 'edit',
        focusedIndex: 1,
        uiMode: 'simple',
        interrupted: true,
      },
      now,
    );
    expect(decision.kind).toBe('prompt');
    if (decision.kind !== 'prompt') return;
    expect(decision.session).toMatchObject({
      format: 'portrait',
      outputKind: 'audio',
      audioFormat: 'm4a',
      easyQuality: 'original',
      easyScreen: 'edit',
      focusedIndex: 1,
      interrupted: true,
    });
    expect(resolveResumeLanding(decision.session, 2).focusedIndex).toBe(1);
    expect(resolveResumeLanding(decision.session, 0)).toMatchObject({
      easyScreen: 'add',
      focusedIndex: null,
    });
  });

  it('silently clears empty, corrupt, expired and completed sessions', async () => {
    const { sessionResumeDecision, SESSION_MAX_AGE_MS } = await import('../src/session');
    expect(sessionResumeDecision(null, now)).toEqual({
      kind: 'fresh',
      clearSaved: false,
      reason: 'none',
    });
    expect(sessionResumeDecision({ savedAt: now, entries: [] }, now)).toMatchObject({
      kind: 'fresh',
      clearSaved: true,
      reason: 'empty',
    });
    expect(sessionResumeDecision({ savedAt: 'soon', entries: [entry] }, now)).toMatchObject({
      reason: 'corrupt',
    });
    expect(
      sessionResumeDecision({ savedAt: now - SESSION_MAX_AGE_MS - 1, entries: [entry] }, now),
    ).toMatchObject({ reason: 'expired' });
    expect(
      sessionResumeDecision(
        { savedAt: now - 1000, completedAt: now - 1000, entries: [entry] },
        now,
      ),
    ).toMatchObject({ reason: 'completed' });
    // Changed after completion: live work again, so prompt.
    expect(
      sessionResumeDecision(
        { savedAt: now - 1000, completedAt: now - 60_000, entries: [entry] },
        now,
      ).kind,
    ).toBe('prompt');
  });

  it('drops corrupt entries and reports unknown kept duration for old entries', async () => {
    const { sessionResumeDecision, summarizeSession } = await import('../src/session');
    const decision = sessionResumeDecision(
      {
        savedAt: now - 1000,
        entries: [
          { name: '', sizeBytes: 1, trimStart: 0, trimEnd: 0 },
          { name: 'old.mp4', sizeBytes: 5, lastModified: 0, trimStart: 0, trimEnd: 0 },
        ],
      },
      now,
    );
    expect(decision.kind).toBe('prompt');
    if (decision.kind !== 'prompt') return;
    expect(decision.session.entries.map((e) => e.name)).toEqual(['old.mp4']);
    expect(summarizeSession(decision.session).keptDurationSec).toBeNull();
  });
});
