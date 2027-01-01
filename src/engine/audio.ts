import { AudioSample } from 'mediabunny';

/**
 * Pure-TypeScript worker-safe PCM audio resampler and channel mixer (f32 interleaved).
 */
export function resampleAudioSample(
  sample: AudioSample,
  targetSampleRate: number,
  targetChannels: number,
  timestamp: number,
  gain = 1,
  /** Optional extra gain by time (seconds from this sample's start), e.g. a fade. */
  envelope?: (offsetSec: number) => number,
): AudioSample {
  const srcRate = sample.sampleRate;
  const srcChannels = sample.numberOfChannels;
  const srcFrames = sample.numberOfFrames;
  const srcBytes = sample.allocationSize({ planeIndex: 0, format: 'f32' });
  const srcBuffer = new Float32Array(srcBytes / 4);
  sample.copyTo(srcBuffer, { planeIndex: 0, format: 'f32' });

  const dstFrames = Math.max(1, Math.round((srcFrames / srcRate) * targetSampleRate));
  const dstBuffer = new Float32Array(dstFrames * targetChannels);
  const ratio = srcFrames / dstFrames;

  for (let i = 0; i < dstFrames; i++) {
    const g = envelope ? gain * envelope(i / targetSampleRate) : gain;
    const srcPos = i * ratio;
    const idx0 = Math.min(srcFrames - 1, Math.floor(srcPos));
    const idx1 = Math.min(srcFrames - 1, idx0 + 1);
    const frac = srcPos - idx0;

    for (let ch = 0; ch < targetChannels; ch++) {
      let s0: number;
      let s1: number;
      if (srcChannels === 1) {
        s0 = srcBuffer[idx0];
        s1 = srcBuffer[idx1];
      } else if (targetChannels === 2 && srcChannels > 2) {
        // Surround -> stereo downmix (5.1 layout FL FR C LFE SL SR): fold
        // centre (dialogue!) and surrounds in instead of dropping them.
        const at = (frame: number, ch: number) =>
          ch < srcChannels ? srcBuffer[frame * srcChannels + ch] : 0;
        const mix = (frame: number) => {
          const c = 0.7071 * at(frame, 2);
          return ch === 0
            ? at(frame, 0) + c + 0.7071 * at(frame, 4)
            : at(frame, 1) + c + 0.7071 * at(frame, 5);
        };
        s0 = mix(idx0) / 1.7071;
        s1 = mix(idx1) / 1.7071;
      } else if (targetChannels === 1) {
        let sum0 = 0;
        let sum1 = 0;
        for (let sc = 0; sc < srcChannels; sc++) {
          sum0 += srcBuffer[idx0 * srcChannels + sc];
          sum1 += srcBuffer[idx1 * srcChannels + sc];
        }
        s0 = sum0 / srcChannels;
        s1 = sum1 / srcChannels;
      } else {
        const sc = Math.min(ch, srcChannels - 1);
        s0 = srcBuffer[idx0 * srcChannels + sc];
        s1 = srcBuffer[idx1 * srcChannels + sc];
      }
      const v = (s0 + (s1 - s0) * frac) * g;
      // Hard limit so a positive gain can't wrap around into loud distortion.
      dstBuffer[i * targetChannels + ch] = v > 1 ? 1 : v < -1 ? -1 : v;
    }
  }

  return new AudioSample({
    data: dstBuffer,
    format: 'f32',
    numberOfChannels: targetChannels,
    sampleRate: targetSampleRate,
    timestamp,
  });
}

/**
 * Silence in 0.5 s chunks, created one at a time so a 2-hour clip without audio never
 * holds more than one chunk in memory. The caller owns (and must close) each sample.
 */
export function* createSilentSamples(
  durationSec: number,
  startTimestamp: number,
  sampleRate: number,
  channels: number,
): Generator<AudioSample, void, void> {
  const chunkSec = 0.5;
  let offset = 0;
  while (offset < durationSec - 0.001) {
    const curDur = Math.min(chunkSec, durationSec - offset);
    const frameCount = Math.max(1, Math.round(curDur * sampleRate));
    yield new AudioSample({
      data: new Float32Array(frameCount * channels),
      format: 'f32',
      numberOfChannels: channels,
      sampleRate,
      timestamp: startTimestamp + offset,
    });
    offset += curDur;
  }
}

/**
 * Downmix and linearly resample a decoded AudioSample (or time slice within it)
 * to a mono `Float32Array` at `targetSampleRate` (e.g. 16000 Hz for Whisper ASR).
 */
export function extractMonoFloat32(
  sample: AudioSample,
  targetSampleRate: number,
  trimStartSec = 0,
  trimEndSec = Infinity,
): Float32Array {
  const srcRate = sample.sampleRate;
  const srcChannels = sample.numberOfChannels;
  const srcFrames = sample.numberOfFrames;
  if (srcFrames <= 0 || srcRate <= 0) return new Float32Array(0);

  const sampleStart = sample.timestamp;
  const sampleDur = sample.duration > 0 ? sample.duration : srcFrames / srcRate;
  const sampleEnd = sampleStart + sampleDur;

  const clipStart = Math.max(sampleStart, trimStartSec);
  const clipEnd = Math.min(sampleEnd, trimEndSec);
  if (clipEnd <= clipStart) return new Float32Array(0);

  const startFrame = Math.min(srcFrames, Math.max(0, Math.floor((clipStart - sampleStart) * srcRate)));
  const endFrame = Math.min(srcFrames, Math.max(startFrame, Math.ceil((clipEnd - sampleStart) * srcRate)));
  const keepFrames = endFrame - startFrame;
  if (keepFrames <= 0) return new Float32Array(0);

  const srcBytes = sample.allocationSize({ planeIndex: 0, format: 'f32' });
  const srcBuffer = new Float32Array(srcBytes / 4);
  sample.copyTo(srcBuffer, { planeIndex: 0, format: 'f32' });

  const dstFrames = Math.max(1, Math.round((keepFrames / srcRate) * targetSampleRate));
  const dst = new Float32Array(dstFrames);
  const ratio = keepFrames / dstFrames;

  for (let i = 0; i < dstFrames; i++) {
    const pos = startFrame + i * ratio;
    const idx0 = Math.min(endFrame - 1, Math.floor(pos));
    const idx1 = Math.min(endFrame - 1, idx0 + 1);
    const frac = pos - idx0;

    let s0 = 0;
    let s1 = 0;
    if (srcChannels === 1) {
      s0 = srcBuffer[idx0];
      s1 = srcBuffer[idx1];
    } else {
      for (let sc = 0; sc < srcChannels; sc++) {
        s0 += srcBuffer[idx0 * srcChannels + sc];
        s1 += srcBuffer[idx1 * srcChannels + sc];
      }
      s0 /= srcChannels;
      s1 /= srcChannels;
    }
    dst[i] = s0 + (s1 - s0) * frac;
  }
  return dst;
}
