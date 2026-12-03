import type { ClipMetadata } from '../src/types';

let nextId = 0;

/** Build a ClipMetadata with sensible H.264/AAC 1080p30 defaults. */
export function makeClip(overrides: Partial<ClipMetadata> = {}): ClipMetadata {
  const durationSec = overrides.durationSec ?? 10;
  return {
    id: `clip-${nextId++}`,
    file: {} as File,
    name: 'clip.mp4',
    sizeBytes: 1_000_000,
    durationSec,
    trimStart: 0,
    trimEnd: durationSec,
    formatName: 'MP4',
    videoCodec: 'avc',
    videoCodecString: 'avc1.640028',
    width: 1920,
    height: 1080,
    fps: 30,
    videoDescriptionHex: 'aa',
    hasAudio: true,
    audioCodec: 'aac',
    audioCodecString: 'mp4a.40.2',
    sampleRate: 48000,
    channels: 2,
    canDecodeVideo: true,
    canDecodeAudio: true,
    ...overrides,
  };
}
