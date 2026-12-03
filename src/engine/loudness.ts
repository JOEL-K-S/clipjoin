import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import type { ClipMetadata } from '../types';

/**
 * Integrated loudness (LUFS) following ITU-R BS.1770-4: K-weighting, 400 ms blocks
 * with 75 % overlap, absolute gate at -70 LUFS and relative gate at -10 LU.
 */
export class LoudnessMeter {
  private readonly blockSize: number;
  private readonly hop: number;
  private readonly filters: Biquad[][];
  private channelSums: number[] = [];
  private filled = 0;
  private ring: Float64Array[];
  private sinceHop = 0;
  private readonly blockPowers: number[] = [];
  private readonly weights: number[];

  constructor(
    readonly sampleRate: number,
    readonly channels: number,
  ) {
    this.blockSize = Math.round(sampleRate * 0.4);
    this.hop = Math.round(sampleRate * 0.1);
    this.filters = Array.from({ length: channels }, () => kWeighting(sampleRate));
    this.ring = Array.from({ length: channels }, () => new Float64Array(this.blockSize));
    this.channelSums = new Array(channels).fill(0);
    this.weights = channelWeights(channels);
  }

  /** Feed interleaved f32 frames. */
  push(interleaved: Float32Array): void {
    const frames = interleaved.length / this.channels;
    for (let f = 0; f < frames; f++) {
      const pos = this.filled % this.blockSize;
      for (let ch = 0; ch < this.channels; ch++) {
        let x = interleaved[f * this.channels + ch];
        for (const bq of this.filters[ch]) x = bq.process(x);
        const sq = x * x;
        this.channelSums[ch] += sq - this.ring[ch][pos];
        this.ring[ch][pos] = sq;
      }
      this.filled++;
      this.sinceHop++;
      if (this.filled >= this.blockSize && this.sinceHop >= this.hop) {
        this.sinceHop = 0;
        let power = 0;
        for (let ch = 0; ch < this.channels; ch++) {
          power += (this.weights[ch] * Math.max(0, this.channelSums[ch])) / this.blockSize;
        }
        this.blockPowers.push(power);
      }
    }
  }

  /** Integrated loudness in LUFS, or null when everything is below the absolute gate. */
  integrated(): number | null {
    const lufs = (p: number) => -0.691 + 10 * Math.log10(p);
    const abs = this.blockPowers.filter((p) => p > 0 && lufs(p) > -70);
    if (abs.length === 0) return null;
    const relGate = lufs(abs.reduce((a, b) => a + b, 0) / abs.length) - 10;
    const rel = abs.filter((p) => lufs(p) > relGate);
    if (rel.length === 0) return null;
    return lufs(rel.reduce((a, b) => a + b, 0) / rel.length);
  }
}

/**
 * BS.1770 channel weights for the usual WebCodecs/AAC channel orders: front channels 1.0,
 * surround channels 1.41, LFE excluded. Layouts we don't recognise weigh every channel 1.0.
 */
export function channelWeights(channels: number): number[] {
  const S = 1.41;
  switch (channels) {
    case 5: // L R C Ls Rs
      return [1, 1, 1, S, S];
    case 6: // 5.1: L R C LFE Ls Rs
      return [1, 1, 1, 0, S, S];
    case 8: // 7.1: L R C LFE Ls Rs Lb Rb
      return [1, 1, 1, 0, S, S, S, S];
    default:
      return new Array(channels).fill(1);
  }
}

/**
 * Map interleaved frames to `dst` channels the same way the export does (see
 * resampleAudioSample): mono is copied to every channel, a mono output averages all
 * channels, otherwise channel k takes source channel min(k, src - 1).
 */
export function mapChannels(buf: Float32Array, src: number, dst: number): Float32Array {
  if (src === dst) return buf;
  const frames = buf.length / src;
  const out = new Float32Array(frames * dst);
  for (let f = 0; f < frames; f++) {
    if (dst === 1) {
      let sum = 0;
      for (let c = 0; c < src; c++) sum += buf[f * src + c];
      out[f] = sum / src;
    } else {
      for (let c = 0; c < dst; c++) out[f * dst + c] = buf[f * src + (src === 1 ? 0 : Math.min(c, src - 1))];
    }
  }
  return out;
}

class Biquad {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  constructor(
    private readonly b0: number,
    private readonly b1: number,
    private readonly b2: number,
    private readonly a1: number,
    private readonly a2: number,
  ) {}
  process(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/** BS.1770 K-weighting (high-shelf + high-pass) for any sample rate. */
function kWeighting(rate: number): Biquad[] {
  // Stage 1: high shelf, +4 dB around 1.68 kHz
  let f0 = 1681.974450955533;
  const G = 3.999843853973347;
  let Q = 0.7071752369554196;
  let K = Math.tan((Math.PI * f0) / rate);
  const Vh = Math.pow(10, G / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const shelf = new Biquad(
    (Vh + (Vb * K) / Q + K * K) / a0,
    (2 * (K * K - Vh)) / a0,
    (Vh - (Vb * K) / Q + K * K) / a0,
    (2 * (K * K - 1)) / a0,
    (1 - K / Q + K * K) / a0,
  );
  // Stage 2: high pass around 38 Hz
  f0 = 38.13547087602444;
  Q = 0.5003270373238773;
  K = Math.tan((Math.PI * f0) / rate);
  a0 = 1 + K / Q + K * K;
  const hp = new Biquad(1, -2, 1, (2 * (K * K - 1)) / a0, (1 - K / Q + K * K) / a0);
  return [shelf, hp];
}

/** Longest stretch of audio decoded in full; longer clips are sampled in windows. */
const FULL_MEASURE_SEC = 300;
const WINDOWS = 24;
const WINDOW_SEC = 5;

/**
 * Measure a clip's loudness over its trim range. Clips over 5 minutes are sampled
 * (24 × 5 s windows spread across the range) so a 2-hour video takes seconds, not minutes.
 */
export async function measureClipLoudness(
  clip: ClipMetadata,
  signal?: AbortSignal,
  /** Channel count of the export, so a mono clip is measured as it will sound in stereo. */
  outputChannels?: number,
): Promise<number | null> {
  if (!clip.hasAudio) return null;
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(clip.file) });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) return null;
    const first = await track.getFirstTimestamp();
    const start = first + Math.max(0, clip.trimStart || 0);
    const end = first + (clip.trimEnd > 0 ? Math.min(clip.trimEnd, clip.durationSec) : clip.durationSec);
    const span = end - start;
    const windows: Array<[number, number]> =
      span <= FULL_MEASURE_SEC
        ? [[start, end]]
        : Array.from({ length: WINDOWS }, (_, k) => {
            const ws = start + ((span - WINDOW_SEC) * k) / (WINDOWS - 1);
            return [ws, ws + WINDOW_SEC] as [number, number];
          });

    const sink = new AudioSampleSink(track);
    let meter: LoudnessMeter | null = null;
    for (const [ws, we] of windows) {
      for await (const sample of sink.samples(ws, we)) {
        try {
          if (signal?.aborted) throw new DOMException('Mixing cancelled by user.', 'AbortError');
          const dst = outputChannels ?? sample.numberOfChannels;
          meter ??= new LoudnessMeter(sample.sampleRate, dst);
          const bytes = sample.allocationSize({ planeIndex: 0, format: 'f32' });
          const buf = new Float32Array(bytes / 4);
          sample.copyTo(buf, { planeIndex: 0, format: 'f32' });
          meter.push(mapChannels(buf, sample.numberOfChannels, dst));
        } finally {
          sample.close();
        }
      }
    }
    return meter?.integrated() ?? null;
  } finally {
    input.dispose();
  }
}

/** Linear gain that moves `loudness` to `target`, limited to ±12 dB. */
export function gainToTarget(loudness: number | null, target: number | null): number {
  if (loudness === null || target === null) return 1;
  const db = Math.max(-12, Math.min(12, target - loudness));
  return Math.pow(10, db / 20);
}
