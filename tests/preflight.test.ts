import { describe, expect, it } from 'vitest';
import { describeExportPlan, preflightMix } from '../src/engine/preflight';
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
      /cannot decode video codec .* phone\.mp4/,
    );
  });

  it('does not require decoders for a pure lossless copy', () => {
    const clips = [makeClip({ canDecodeVideo: false }), makeClip({ canDecodeVideo: false })];
    expect(preflightMix(clips, 'auto', analyzeCompatibility(clips))).toBeNull();
  });

  it('needs at least two clips', () => {
    expect(preflightMix([makeClip()], 'auto', analyzeCompatibility([makeClip()]))).toMatch(/at least 2/);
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
