import { BufferTarget, MkvOutputFormat, Mp4OutputFormat, Output, TextSubtitleSource } from 'mediabunny';
import { describe, expect, it } from 'vitest';
import {
  asrChunksToCues,
  findActiveCueIndex,
  formatEditableTimestamp,
  formatSrt,
  formatSrtTimestamp,
  formatVtt,
  formatVttTimestamp,
  hasAnyMixCaptions,
  mergeCueWithNext,
  normalizeCues,
  parseSrt,
  parseSubtitles,
  parseTimestamp,
  parseVtt,
  remapCaptionsForMix,
  sanitizeCueText,
  splitCue,
} from '../src/captions';
import type { CaptionCue } from '../src/types';
import { makeClip } from './helpers';

describe('captions timestamps and sanitization', () => {
  it('formats WebVTT, SRT, and editable timestamps consistently', () => {
    expect(formatVttTimestamp(0)).toBe('00:00:00.000');
    expect(formatVttTimestamp(65.432)).toBe('00:01:05.432');
    expect(formatVttTimestamp(3723.9999)).toBe('01:02:04.000');

    expect(formatSrtTimestamp(65.432)).toBe('00:01:05,432');
    expect(formatEditableTimestamp(65.4)).toBe('1:05.400');
    expect(formatEditableTimestamp(3661.25)).toBe('1:01:01.250');
  });

  it('parses timestamps in flexible formats and rejects invalid input', () => {
    expect(parseTimestamp('00:01:05.432')).toBeCloseTo(65.432, 3);
    expect(parseTimestamp('01:02:03,500')).toBeCloseTo(3723.5, 3);
    expect(parseTimestamp('02:30.250')).toBeCloseTo(150.25, 3);
    expect(parseTimestamp('42.5')).toBeCloseTo(42.5, 3);
    expect(parseTimestamp('')).toBeNull();
    expect(parseTimestamp('00:75.000')).toBeNull();
    expect(parseTimestamp('-1')).toBeNull();
    expect(parseTimestamp('not-a-time')).toBeNull();
  });

  it('sanitizes double newlines and cue arrows so WebVTT cues never split prematurely', () => {
    expect(sanitizeCueText('hello\r\n\r\nworld --> next')).toBe('hello\nworld -> next');
  });
});

describe('captions VTT and SRT formatting & parsing', () => {
  const sampleCues: CaptionCue[] = [
    { id: 'c1', startSec: 1.25, endSec: 4.5, text: 'First line\nSecond line' },
    { id: 'c2', startSec: 5.0, endSec: 8.75, text: 'Moving right -> ahead' },
  ];

  it('produces WebVTT that muxes cleanly via Mediabunny TextSubtitleSource into MP4 and MKV', async () => {
    const vtt = formatVtt(sampleCues);
    expect(vtt.startsWith('WEBVTT\n\n')).toBe(true);

    for (const format of [new Mp4OutputFormat(), new MkvOutputFormat()]) {
      const target = new BufferTarget();
      const output = new Output({ format, target });
      const subtitleSource = new TextSubtitleSource('webvtt');
      output.addSubtitleTrack(subtitleSource, { languageCode: 'eng', name: 'Captions' });
      await output.start();
      await subtitleSource.add(vtt);
      await subtitleSource.close();
      await output.finalize();

      expect(target.buffer).not.toBeNull();
      expect(target.buffer!.byteLength).toBeGreaterThan(0);
    }
  });

  it('parses VTT files with BOM, headers, NOTE blocks, cue ids, and inline tags', () => {
    const rawVtt =
      '\uFEFFWEBVTT - Title\nKind: captions\n\nNOTE ignore this comment\n\nintro\n00:01.000 --> 00:03.500 align:start position:10%\n<v Speaker>Hello</v> <b>world</b>!\n\n2\n00:00:05.000 --> 00:07.250\nSecond cue';
    const parsed = parseVtt(rawVtt);
    expect(parsed.map(({ startSec, endSec, text }) => ({ startSec, endSec, text }))).toEqual([
      { startSec: 1, endSec: 3.5, text: 'Hello world!' },
      { startSec: 5, endSec: 7.25, text: 'Second cue' },
    ]);
  });

  it('round-trips SRT format cleanly', () => {
    const srt = formatSrt(sampleCues);
    expect(srt).toContain('1\n00:00:01,250 --> 00:00:04,500\n');
    const parsed = parseSrt(srt);
    expect(parsed.map(({ startSec, endSec, text }) => ({ startSec, endSec, text }))).toEqual([
      { startSec: 1.25, endSec: 4.5, text: 'First line\nSecond line' },
      { startSec: 5, endSec: 8.75, text: 'Moving right -> ahead' },
    ]);
    expect(parseSubtitles(srt)).toHaveLength(2);
  });

  it('sorts and enforces monotonic non-decreasing start times in normalizeCues', () => {
    const normalized = normalizeCues(
      [
        { id: 'b', startSec: 5, endSec: 7, text: 'Second' },
        { id: 'a', startSec: 1, endSec: 3, text: 'First' },
        { id: 'empty', startSec: 4, endSec: 5, text: '   ' },
        { id: 'tiny', startSec: 4, endSec: 4.01, text: 'Too short' },
      ],
      10,
    );
    expect(normalized.map((c) => c.id)).toEqual(['a', 'b']);
  });
});

describe('asrChunksToCues and mix remapping', () => {
  it('maps ASR chunks across multiple kept trim ranges back to source clip timestamps', () => {
    const ranges = [
      { start: 10, end: 20 },
      { start: 35, end: 45 },
    ];
    const cues = asrChunksToCues(
      [
        { text: ' First range speech', timestamp: [1.5, 4.0] },
        { text: ' crosses edge cleanly here', timestamp: [8.0, 12.0] },
        { text: ' final words', timestamp: [18.0, null] },
      ],
      ranges,
    );

    expect(cues).toHaveLength(4);
    expect(cues[0]).toMatchObject({ startSec: 11.5, endSec: 14.0, text: 'First range speech' });
    expect(cues[1]).toMatchObject({ startSec: 18.0, endSec: 20.0, text: 'crosses edge' });
    expect(cues[2]).toMatchObject({ startSec: 35.0, endSec: 37.0, text: 'cleanly here' });
    expect(cues[3]).toMatchObject({ startSec: 43.0, endSec: 45.0, text: 'final words' });
  });

  it('uses fallbackText when whisper omits chunk timestamps', () => {
    const cues = asrChunksToCues([], [{ start: 5, end: 9 }], 'Hello everyone');
    expect(cues).toHaveLength(1);
    expect(cues[0]).toMatchObject({ startSec: 5, endSec: 9, text: 'Hello everyone' });
  });

  it('remaps multi-clip and multi-range captions onto MixSegment offsets cleanly', () => {
    const c1 = makeClip({
      id: 'c1',
      durationSec: 20,
      trimStart: 2,
      trimEnd: 8,
      extraRanges: [{ start: 12, end: 16 }],
      captions: [
        { id: '1', startSec: 0.5, endSec: 1.5, text: 'Trimmed away before start' },
        { id: '2', startSec: 3, endSec: 5, text: 'Clip one part one' },
        { id: '3', startSec: 13, endSec: 15, text: 'Clip one part two' },
      ],
    });
    const c2 = makeClip({
      id: 'c2',
      durationSec: 12,
      trimStart: 0,
      trimEnd: 10,
      captions: [{ id: '4', startSec: 2, endSec: 4, text: 'Clip two intro' }],
    });

    expect(hasAnyMixCaptions([c1, c2])).toBe(true);

    // Without explicit segments: sequential (6s + 4s + 10s = 20s)
    const sequential = remapCaptionsForMix([c1, c2]);
    expect(sequential.map(({ startSec, endSec, text }) => ({ startSec, endSec, text }))).toEqual([
      { startSec: 1, endSec: 3, text: 'Clip one part one' },
      { startSec: 7, endSec: 9, text: 'Clip one part two' },
      { startSec: 12, endSec: 14, text: 'Clip two intro' },
    ]);

    // With explicit MixSegment offsets (simulating keyframe-aligned boundaries)
    const aligned = remapCaptionsForMix(
      [c1, c2],
      [
        { clipId: 'c1#1', startSec: 0, endSec: 6 },
        { clipId: 'c1#2', startSec: 6.2, endSec: 10.2 },
        { clipId: 'c2', startSec: 10.2, endSec: 20.2 },
      ],
    );
    expect(aligned.map(({ startSec, endSec, text }) => ({ startSec, endSec, text }))).toEqual([
      { startSec: 1, endSec: 3, text: 'Clip one part one' },
      { startSec: 7.2, endSec: 9.2, text: 'Clip one part two' },
      { startSec: 12.2, endSec: 14.2, text: 'Clip two intro' },
    ]);
  });

  it('splits, merges, and locates active cues accurately', () => {
    const initial: CaptionCue[] = [
      { id: 'c1', startSec: 0, endSec: 4, text: 'Hello world today' },
      { id: 'c2', startSec: 5, endSec: 8, text: 'Next sentence' },
    ];
    const split = splitCue(initial, 'c1', 2);
    expect(split).toHaveLength(3);
    expect(split[0].endSec).toBe(2);
    expect(split[1].startSec).toBe(2);
    expect(`${split[0].text} ${split[1].text}`).toBe('Hello world today');

    const merged = mergeCueWithNext(split, split[0].id);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ startSec: 0, endSec: 4, text: 'Hello world today' });

    expect(findActiveCueIndex(merged, 1.5)).toBe(0);
    expect(findActiveCueIndex(merged, 4.5)).toBe(-1);
    expect(findActiveCueIndex(merged, 6)).toBe(1);
  });
});
