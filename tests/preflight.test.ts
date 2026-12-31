import { describe, expect, it } from 'vitest';
import {
  chooseMixPlan,
  clipGainLinear,
  clipsMatchExactSize,
  decodeBlockersForPlan,
  describeExportPlan,
  formatGainDb,
  hasCustomAudioGain,
  preflightMix,
} from '../src/engine/preflight';
import { analyzeCompatibility } from '../src/probe';
import { makeClip } from './helpers';

describe('preflightMix', () => {
  const matched = [makeClip({ name: 'a.mp4' }), makeClip({ name: 'b.mp4', durationSec: 60 })];
  const mismatched = [
    makeClip({ name: 'main.mp4', durationSec: 60 }),
    makeClip({ name: 'small.mp4', width: 640, height: 360 }),
  ];

  it('allows matching clips in every mode', () => {
    for (const mode of ['auto', 'copy', 'reencode'] as const) {
      expect(preflightMix(matched, mode, analyzeCompatibility(matched))).toBeNull();
    }
  });

  it('refuses forced Lossless on mismatched clips', () => {
    const msg = preflightMix(mismatched, 'copy', analyzeCompatibility(mismatched));
    expect(msg).toMatch(/Lossless mode needs every clip to match main\.mp4/);
    expect(msg).toMatch(/resolution/);
  });

  it('refuses re-encoding clips the browser cannot decode', () => {
    const clips = [...mismatched, makeClip({ name: 'phone.mp4', videoCodec: 'hevc', canDecodeVideo: false })];
    expect(preflightMix(clips, 'auto', analyzeCompatibility(clips))).toMatch(
      /can't decode the video .* phone\.mp4/,
    );
  });

  it('does not require decoders for a pure lossless copy', () => {
    const clips = [makeClip({ canDecodeVideo: false }), makeClip({ canDecodeVideo: false })];
    expect(preflightMix(clips, 'auto', analyzeCompatibility(clips))).toBeNull();
  });

  it('allows a single video (trim-and-export) in every mode', () => {
    const single = [makeClip({ name: 'only.mp4', trimStart: 5, trimEnd: 25 })];
    for (const mode of ['auto', 'copy', 'reencode'] as const) {
      expect(preflightMix(single, mode, analyzeCompatibility(single))).toBeNull();
    }
    expect(chooseMixPlan('auto', analyzeCompatibility(single))).toBe('copy');
  });

  it('still rejects an empty queue', () => {
    expect(preflightMix([], 'auto', analyzeCompatibility([]))).toMatch(/add a video/i);
  });
});

describe('describeExportPlan', () => {
  const matched = [makeClip({ name: 'a.mp4' }), makeClip({ name: 'b.mp4', durationSec: 60 })];
  const mismatched = [
    makeClip({ name: 'main.mp4', durationSec: 60 }),
    makeClip({ name: 'small.mp4', width: 640, height: 360 }),
  ];

  it('labels lossless, forced re-encode and needed re-encode', () => {
    expect(describeExportPlan('auto', analyzeCompatibility(matched)).label).toBe('Instant lossless');
    expect(describeExportPlan('reencode', analyzeCompatibility(matched)).kind).toBe('reencode');
    const plan = describeExportPlan('auto', analyzeCompatibility(mismatched));
    expect(plan.label).toBe('Full re-encode needed');
    expect(plan.detail).toMatch(/^small\.mp4: .*resolution/);
    expect(describeExportPlan('copy', analyzeCompatibility(mismatched)).label).toBe('Lossless not possible');
  });
});

describe('chooseMixPlan', () => {
  const matched = [makeClip({ name: 'a.mp4' }), makeClip({ name: 'b.mp4', durationSec: 60 })];
  const audioOnly = [
    makeClip({ name: 'main.mp4', durationSec: 60 }),
    makeClip({ name: 'cd.mp4', sampleRate: 44100 }),
  ];
  const videoDiff = [
    makeClip({ name: 'main.mp4', durationSec: 60 }),
    makeClip({ name: 'sd.mp4', width: 640 }),
  ];

  it('copies everything when clips match', () => {
    expect(chooseMixPlan('auto', analyzeCompatibility(matched))).toBe('copy');
  });

  it('keeps video lossless when only the audio differs', () => {
    const compat = analyzeCompatibility(audioOnly);
    expect(compat.canPacketCopy).toBe(false);
    expect(compat.canCopyVideo).toBe(true);
    expect(chooseMixPlan('auto', compat)).toBe('audio');
  });

  it('re-encodes the audio for loudness matching even when clips match', () => {
    expect(chooseMixPlan('auto', analyzeCompatibility(matched), { matchLoudness: true })).toBe('audio');
  });

  it('falls back to a full re-encode when the video differs', () => {
    expect(chooseMixPlan('auto', analyzeCompatibility(videoDiff), { matchLoudness: true })).toBe('reencode');
  });

  it('respects forced modes and ignores loudness matching in Lossless', () => {
    expect(chooseMixPlan('copy', analyzeCompatibility(matched), { matchLoudness: true })).toBe('copy');
    expect(chooseMixPlan('reencode', analyzeCompatibility(matched))).toBe('reencode');
  });

  it('needs audio decoders, but not video decoders, for the audio plan', () => {
    const clips = [
      makeClip({ name: 'main.mp4', durationSec: 60, canDecodeVideo: false }),
      makeClip({ name: 'cd.mp4', sampleRate: 44100, canDecodeVideo: false }),
    ];
    expect(preflightMix(clips, 'auto', analyzeCompatibility(clips))).toBeNull();
    clips[1].canDecodeAudio = false;
    expect(preflightMix(clips, 'auto', analyzeCompatibility(clips))).toMatch(
      /can't decode the .* audio in cd\.mp4/,
    );
  });

  it('describes the audio plan', () => {
    const plan = describeExportPlan('auto', analyzeCompatibility(audioOnly));
    expect(plan.kind).toBe('audio');
    expect(plan.label).toBe('Lossless video, audio re-encoded');
    expect(plan.detail).toMatch(/sample rate/);
    expect(describeExportPlan('auto', analyzeCompatibility(matched), { matchLoudness: true }).detail).toMatch(
      /match levels/,
    );
  });
});

describe('fades', () => {
  const matched = [makeClip({ name: 'a.mp4' }), makeClip({ name: 'b.mp4', durationSec: 60 })];
  it('force a full re-encode in Auto, but never override Lossless', () => {
    const compat = analyzeCompatibility(matched);
    expect(chooseMixPlan('auto', compat, { fadeSec: 0.5 })).toBe('reencode');
    expect(chooseMixPlan('auto', compat, { fadeSec: 0 })).toBe('copy');
    expect(chooseMixPlan('copy', compat, { fadeSec: 1 })).toBe('copy');
    const plan = describeExportPlan('auto', compat, { fadeSec: 1 });
    expect(plan.kind).toBe('reencode');
    expect(plan.detail).toMatch(/1 s fades/);
  });
});

describe('per-clip audio gain', () => {
  const matched = [makeClip({ name: 'a.mp4' }), makeClip({ name: 'b.mp4', durationSec: 60 })];

  it('converts dB and mute state to linear gain multipliers safely', () => {
    expect(clipGainLinear(makeClip({ hasAudio: true }))).toBe(1);
    expect(clipGainLinear(makeClip({ hasAudio: true, audioGainDb: 6 }))).toBeCloseTo(Math.pow(10, 6 / 20), 5);
    expect(clipGainLinear(makeClip({ hasAudio: true, audioGainDb: -6 }))).toBeCloseTo(Math.pow(10, -6 / 20), 5);
    expect(clipGainLinear(makeClip({ hasAudio: true, audioGainDb: 6, audioMuted: true }))).toBe(0);
    expect(clipGainLinear(makeClip({ hasAudio: false, audioGainDb: 6 }))).toBe(0);
    // Clamps out-of-range dB values.
    expect(clipGainLinear(makeClip({ hasAudio: true, audioGainDb: 99 }))).toBeCloseTo(Math.pow(10, 12 / 20), 5);
    expect(clipGainLinear(makeClip({ hasAudio: true, audioGainDb: -99 }))).toBeCloseTo(Math.pow(10, -24 / 20), 5);
  });

  it('detects custom gains only on clips with audio and formats badges clearly', () => {
    expect(hasCustomAudioGain(matched)).toBe(false);
    expect(hasCustomAudioGain([makeClip({ hasAudio: false, audioMuted: true })])).toBe(false);
    expect(hasCustomAudioGain([makeClip({ hasAudio: true, audioGainDb: 3.5 })])).toBe(true);
    expect(hasCustomAudioGain([makeClip({ hasAudio: true, audioMuted: true })])).toBe(true);

    expect(formatGainDb(0, false)).toBe('0 dB');
    expect(formatGainDb(4.5, false)).toBe('+4.5 dB');
    expect(formatGainDb(-6, false)).toBe('-6.0 dB');
    expect(formatGainDb(6, true)).toBe('Muted');
  });

  it('re-encodes only audio in Auto mode when per-clip gain is set', () => {
    const compat = analyzeCompatibility(matched);
    expect(chooseMixPlan('auto', compat, { audioGain: true })).toBe('audio');
    expect(chooseMixPlan('copy', compat, { audioGain: true })).toBe('copy');
    const plan = describeExportPlan('auto', compat, { audioGain: true });
    expect(plan.kind).toBe('audio');
    expect(plan.label).toBe('Lossless video, audio re-encoded');
    expect(plan.detail).toMatch(/per-clip gain/);
  });
});

describe('exact-size (Easy Portrait/Landscape) plan logic', () => {
  const landscape = [makeClip({ name: 'a.mp4' }), makeClip({ name: 'b.mp4', durationSec: 60 })];
  const portrait = [
    makeClip({ name: 'a.mp4', width: 1080, height: 1920 }),
    makeClip({ name: 'b.mp4', width: 1080, height: 1920, durationSec: 60 }),
  ];
  const exactLandscape = { width: 1920, height: 1080, allClipsMatch: true };
  const exactPortraitMiss = { width: 1080, height: 1920, allClipsMatch: false };

  it('detects when every clip already matches the exact size', () => {
    expect(clipsMatchExactSize(landscape, 1920, 1080)).toBe(true);
    expect(clipsMatchExactSize(landscape, 1080, 1920)).toBe(false);
    expect(clipsMatchExactSize(portrait, 1080, 1920)).toBe(true);
    expect(clipsMatchExactSize([], 1920, 1080)).toBe(false);
    expect(clipsMatchExactSize([makeClip({ width: null })], 1920, 1080)).toBe(false);
  });

  it('keeps lossless Auto when clips already match the chosen format', () => {
    const compat = analyzeCompatibility(landscape);
    expect(chooseMixPlan('auto', compat, { exactResolution: exactLandscape })).toBe('copy');
    expect(describeExportPlan('auto', compat, { exactResolution: exactLandscape }).label).toBe(
      'Instant lossless',
    );
  });

  it('forces re-encode in Auto when clips do not match the chosen format', () => {
    const compat = analyzeCompatibility(landscape);
    expect(chooseMixPlan('auto', compat, { exactResolution: exactPortraitMiss })).toBe('reencode');
    const plan = describeExportPlan('auto', compat, { exactResolution: exactPortraitMiss });
    expect(plan.kind).toBe('reencode');
    expect(plan.detail).toMatch(/1080×1920/);
  });

  it('does not change Advanced Lossless behavior', () => {
    const compat = analyzeCompatibility(landscape);
    expect(chooseMixPlan('copy', compat, { exactResolution: exactPortraitMiss })).toBe('copy');
    expect(chooseMixPlan('auto', compat)).toBe('copy');
  });

  it('single clip: lossless when it already matches the chosen format', () => {
    const single = [makeClip({ name: 'reel.mp4', width: 1080, height: 1920 })];
    const exact = { width: 1080, height: 1920, allClipsMatch: clipsMatchExactSize(single, 1080, 1920) };
    expect(exact.allClipsMatch).toBe(true);
    expect(chooseMixPlan('auto', analyzeCompatibility(single), { exactResolution: exact })).toBe('copy');
    expect(preflightMix(single, 'auto', analyzeCompatibility(single), { exactResolution: exact })).toBeNull();
    expect(describeExportPlan('auto', analyzeCompatibility(single), { exactResolution: exact }).detail).toMatch(
      /copied as-is/,
    );
  });

  it('single clip: re-encodes to the exact format when it does not match', () => {
    const single = [makeClip({ name: 'wide.mp4' })]; // 1920x1080, Portrait chosen
    const exact = { width: 1080, height: 1920, allClipsMatch: clipsMatchExactSize(single, 1080, 1920) };
    expect(exact.allClipsMatch).toBe(false);
    expect(chooseMixPlan('auto', analyzeCompatibility(single), { exactResolution: exact })).toBe('reencode');
    expect(preflightMix(single, 'auto', analyzeCompatibility(single), { exactResolution: exact })).toBeNull();
    const plan = describeExportPlan('auto', analyzeCompatibility(single), { exactResolution: exact });
    expect(plan.kind).toBe('reencode');
    expect(plan.detail).toMatch(/Your video will be fitted into exactly 1080×1920/);
  });

  it('preflight requires decodable clips when exact size forces re-encode', () => {
    const clips = [
      makeClip({ name: 'a.mp4' }),
      makeClip({ name: 'phone.mp4', canDecodeVideo: false }),
    ];
    const msg = preflightMix(clips, 'auto', analyzeCompatibility(clips), {
      exactResolution: exactPortraitMiss,
    });
    expect(msg).toMatch(/can't decode the video .* phone\.mp4/);
  });
});

describe('decodeBlockersForPlan (Dolby ec-3 audio)', () => {
  const dolby = () =>
    makeClip({
      name: 'movie.mkv',
      audioCodec: null,
      audioCodecString: 'ec-3',
      channels: 6,
      canDecodeAudio: false,
    });

  it('never blocks a pure lossless copy of matching Dolby clips', () => {
    const clips = [dolby(), dolby()];
    const compat = analyzeCompatibility(clips);
    expect(chooseMixPlan('auto', compat)).toBe('copy');
    expect(decodeBlockersForPlan(clips, 'auto', compat)).toEqual([]);
    expect(decodeBlockersForPlan(clips, 'copy', compat)).toEqual([]);
    expect(preflightMix(clips, 'auto', compat)).toBeNull();
  });

  it('blocks the audio plan and the re-encode plan, naming Dolby plainly', () => {
    const clips = [makeClip({ name: 'main.mp4', durationSec: 60 }), dolby()];
    // Audio differs (AAC vs ec-3) but video matches: audio plan.
    const compat = analyzeCompatibility(clips);
    expect(chooseMixPlan('auto', compat)).toBe('audio');
    expect(decodeBlockersForPlan(clips, 'auto', compat).map((c) => c.name)).toEqual(['movie.mkv']);
    const msg = preflightMix(clips, 'auto', compat);
    expect(msg).toMatch(/Dolby Digital Plus \(ec-3\)/);
    expect(msg).toMatch(/Convert just the audio to AAC/);
    // Forced re-encode blocks on the same clip.
    expect(decodeBlockersForPlan(clips, 'reencode', compat).map((c) => c.name)).toEqual([
      'movie.mkv',
    ]);
  });

  it('blocks re-encode on undecodable video, but not the audio plan', () => {
    const clips = [
      makeClip({ name: 'main.mp4', durationSec: 60, canDecodeVideo: false }),
      makeClip({ name: 'cd.mp4', sampleRate: 44100, canDecodeVideo: false }),
    ];
    const compat = analyzeCompatibility(clips);
    expect(chooseMixPlan('auto', compat)).toBe('audio');
    expect(decodeBlockersForPlan(clips, 'auto', compat)).toEqual([]);
    expect(decodeBlockersForPlan(clips, 'reencode', compat)).toHaveLength(2);
  });

  it('dedupes expanded trim parts of the same clip', () => {
    const clip = dolby();
    const part = { ...clip, id: `${clip.id}#2` };
    const clips = [clip, part, makeClip({ name: 'other.mp4', width: 640 })];
    const blockers = decodeBlockersForPlan(clips, 'reencode', analyzeCompatibility(clips));
    expect(blockers.map((c) => c.id)).toEqual([clip.id, part.id]);
    const sameId = [clip, { ...clip }, makeClip({ name: 'other.mp4', width: 640 })];
    expect(decodeBlockersForPlan(sameId, 'reencode', analyzeCompatibility(sameId))).toHaveLength(1);
  });
});

describe('audio-only plan', () => {
  it('always re-encodes audio, even when lossless copy would work', () => {
    const clips = [makeClip({ name: 'a.mp4' }), makeClip({ name: 'b.mp4' })];
    const compat = analyzeCompatibility(clips);
    expect(chooseMixPlan('auto', compat)).toBe('copy');
    expect(chooseMixPlan('auto', compat, { audioOnly: true })).toBe('audio-only');
    expect(chooseMixPlan('copy', compat, { audioOnly: true })).toBe('audio-only');
  });

  it('blocks on undecodable audio (ec-3) but not undecodable video', () => {
    const dolby = makeClip({
      name: 'movie.mkv',
      audioCodec: null,
      audioCodecString: 'ec-3',
      channels: 6,
      canDecodeAudio: false,
    });
    const clips = [dolby, makeClip({ name: 'b.mp4' })];
    const compat = analyzeCompatibility(clips);
    expect(
      decodeBlockersForPlan(clips, 'auto', compat, { audioOnly: true }).map((c) => c.name),
    ).toEqual(['movie.mkv']);
    expect(preflightMix(clips, 'auto', compat, { audioOnly: true })).toMatch(/ec-3/);

    const blind = [makeClip({ name: 'x.mp4', canDecodeVideo: false })];
    expect(
      decodeBlockersForPlan(blind, 'auto', analyzeCompatibility(blind), { audioOnly: true }),
    ).toEqual([]);
    expect(preflightMix(blind, 'auto', analyzeCompatibility(blind), { audioOnly: true })).toBeNull();
  });

  it('refuses a queue with no sound at all', () => {
    const clips = [makeClip({ hasAudio: false }), makeClip({ hasAudio: false })];
    const msg = preflightMix(clips, 'auto', analyzeCompatibility(clips), { audioOnly: true });
    expect(msg).toMatch(/no sound/);
  });

  it('describes the audio-only plan', () => {
    const clips = [makeClip()];
    const plan = describeExportPlan('auto', analyzeCompatibility(clips), { audioOnly: true });
    expect(plan.kind).toBe('audio');
    expect(plan.label).toBe('Audio only');
  });
});

describe('pure audio files', () => {
  it('cannot export as video, but export fine as audio', () => {
    const song = makeClip({
      name: 'song.mp3',
      width: null,
      height: null,
      videoCodec: null,
      canDecodeVideo: false,
      audioCodec: 'mp3',
    });
    const clips = [song, makeClip({ name: 'clip.mp4' })];
    const compat = analyzeCompatibility(clips);
    expect(preflightMix(clips, 'auto', compat)).toMatch(/no picture/);
    expect(preflightMix(clips, 'auto', compat, { audioOnly: true })).toBeNull();
  });
});
