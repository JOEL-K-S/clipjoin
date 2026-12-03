import { describe, expect, it } from 'vitest';
import { analyzeCompatibility } from '../src/probe';
import { makeClip } from './helpers';

describe('analyzeCompatibility', () => {
  it('reports no clips', () => {
    expect(analyzeCompatibility([]).canPacketCopy).toBe(false);
  });

  it('allows packet copy when every clip matches', () => {
    const report = analyzeCompatibility([
      makeClip({ name: 'intro.mp4', durationSec: 5 }),
      makeClip({ name: 'main.mp4', durationSec: 7200 }),
      makeClip({ name: 'outro.mp4', durationSec: 5 }),
    ]);
    expect(report.canPacketCopy).toBe(true);
    expect(report.referenceName).toBe('main.mp4');
    expect(report.mismatchedIndices).toEqual([]);
  });

  it('picks the longest profile as reference so short intros never force re-encoding the main video', () => {
    const report = analyzeCompatibility([
      makeClip({ name: 'intro.mp4', durationSec: 5, width: 1280, height: 720 }),
      makeClip({ name: 'outro.mp4', durationSec: 5, width: 1280, height: 720 }),
      makeClip({ name: 'main.mp4', durationSec: 7200 }),
    ]);
    expect(report.canPacketCopy).toBe(false);
    expect(report.referenceIndex).toBe(2);
    expect(report.mismatchedIndices).toEqual([0, 1]);
    expect(report.clipDiffs[0]).toContain('Res');
  });

  it('tags codec, fps, SPS/PPS and audio differences', () => {
    const report = analyzeCompatibility([
      makeClip({ name: 'main.mp4', durationSec: 600 }),
      makeClip({ name: 'hevc.mp4', videoCodec: 'hevc', videoCodecString: 'hvc1.1.6.L120.90' }),
      makeClip({ name: 'fps.mp4', fps: 60 }),
      makeClip({ name: 'sps.mp4', videoDescriptionHex: 'bb' }),
      makeClip({ name: 'silent.mp4', hasAudio: false }),
      makeClip({ name: 'rate.mp4', sampleRate: 44100 }),
    ]);
    expect(report.clipDiffs[1]).toEqual(['Codec']);
    expect(report.clipDiffs[2]).toEqual(['FPS']);
    expect(report.clipDiffs[3]).toEqual(['SPS/PPS']);
    expect(report.clipDiffs[4]).toEqual(['Audio']);
    expect(report.clipDiffs[5]).toEqual(['Audio']);
  });

  it('ignores small frame-rate jitter', () => {
    const report = analyzeCompatibility([makeClip({ fps: 29.97, durationSec: 60 }), makeClip({ fps: 30 })]);
    expect(report.canPacketCopy).toBe(true);
  });
});
