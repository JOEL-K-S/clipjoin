import { describe, expect, it } from 'vitest';
import { LoudnessMeter, gainToTarget } from '../src/engine/loudness';

function sine(amplitude: number, seconds: number, rate = 48000, channels = 1, freq = 997): Float32Array {
  const frames = Math.round(seconds * rate);
  const out = new Float32Array(frames * channels);
  for (let i = 0; i < frames; i++) {
    const v = amplitude * Math.sin((2 * Math.PI * freq * i) / rate);
    for (let ch = 0; ch < channels; ch++) out[i * channels + ch] = v;
  }
  return out;
}

function measure(buf: Float32Array, rate = 48000, channels = 1): number | null {
  const m = new LoudnessMeter(rate, channels);
  // Feed in chunks like a decoder would
  const chunk = 1024 * channels;
  for (let i = 0; i < buf.length; i += chunk) m.push(buf.subarray(i, i + chunk));
  return m.integrated();
}

describe('LoudnessMeter', () => {
  it('matches the BS.1770 reference: full-scale 997 Hz sine on one channel is about -3.01 LUFS', () => {
    expect(measure(sine(1, 3))).toBeCloseTo(-3.01, 1);
  });

  it('reads stereo as the sum of both channels (0 LUFS for full scale)', () => {
    expect(measure(sine(1, 3, 48000, 2), 48000, 2)).toBeCloseTo(0, 1);
  });

  it('works at 44.1 kHz', () => {
    expect(measure(sine(1, 3, 44100), 44100)).toBeCloseTo(-3.01, 1);
  });

  it('drops 6 dB when the amplitude halves', () => {
    const a = measure(sine(1, 3))!;
    const b = measure(sine(0.5, 3))!;
    expect(a - b).toBeCloseTo(6.02, 1);
  });

  it('returns null for silence', () => {
    expect(measure(new Float32Array(48000 * 2))).toBeNull();
  });

  it('gates out quiet passages so silence between sentences does not drag the level down', () => {
    const loud = sine(0.5, 3);
    const withGap = new Float32Array(loud.length * 2);
    withGap.set(loud, 0); // 3 s tone, then 3 s of silence
    expect(measure(withGap)! - measure(loud)!).toBeCloseTo(0, 0);
  });
});

describe('gainToTarget', () => {
  it('converts the loudness difference to a linear gain', () => {
    expect(gainToTarget(-20, -14)).toBeCloseTo(Math.pow(10, 6 / 20), 5);
    expect(gainToTarget(-10, -16)).toBeCloseTo(Math.pow(10, -6 / 20), 5);
  });

  it('limits the change to 12 dB either way', () => {
    expect(gainToTarget(-60, -14)).toBeCloseTo(Math.pow(10, 12 / 20), 5);
    expect(gainToTarget(0, -30)).toBeCloseTo(Math.pow(10, -12 / 20), 5);
  });

  it('leaves clips alone when either level is unknown', () => {
    expect(gainToTarget(null, -14)).toBe(1);
    expect(gainToTarget(-20, null)).toBe(1);
  });
});

describe('channel handling', () => {
  it('weighs surround channels 1.41 and ignores LFE in 5.1', async () => {
    const { channelWeights } = await import('../src/engine/loudness');
    expect(channelWeights(6)).toEqual([1, 1, 1, 0, 1.41, 1.41]);
    expect(channelWeights(2)).toEqual([1, 1]);
  });

  it('measures a mono clip as it will sound when copied to both stereo channels (+3 dB)', async () => {
    const { mapChannels } = await import('../src/engine/loudness');
    const mono = sine(0.5, 3);
    const asStereo = measure(mapChannels(mono, 1, 2), 48000, 2)!;
    expect(asStereo - measure(mono)!).toBeCloseTo(3.01, 1);
    expect(Array.from(mapChannels(new Float32Array([1, 0, 0.5, 0.5]), 2, 1))).toEqual([0.5, 0.5]);
  });
});
