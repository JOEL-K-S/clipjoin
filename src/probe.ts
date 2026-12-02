import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import type { ClipMetadata, CompatibilityReport } from './types';

function toHex(bytes: AllowSharedBufferSource | undefined | null): string | null {
  if (!bytes) return null;
  const view = ArrayBuffer.isView(bytes)
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < view.length; i++) {
    out += view[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Probe video headers lazily via BlobSource without loading multi-GB files into memory
 * and without decoding video frames.
 */
export async function probeVideoFile(
  file: File,
  id: string,
  fileHandle?: FileSystemFileHandle,
): Promise<ClipMetadata> {
  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file),
  });

  try {
    const canRead = await input.canRead();
    if (!canRead) {
      throw new Error(`Unsupported or unreadable media format: ${file.name}`);
    }

    const format = await input.getFormat();
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      throw new Error(`No video track found in ${file.name}`);
    }

    const audioTrack = await input.getPrimaryAudioTrack();

    let duration = await input.getDurationFromMetadata();
    if (duration === null || !Number.isFinite(duration) || duration <= 0) {
      duration = await input.computeDuration();
    }

    const [
      videoCodec,
      videoCodecString,
      displayWidth,
      displayHeight,
      videoDecoderConfig,
      canDecodeVideo,
      packetStats,
    ] = await Promise.all([
      videoTrack.getCodec(),
      videoTrack.getCodecParameterString(),
      videoTrack.getDisplayWidth(),
      videoTrack.getDisplayHeight(),
      videoTrack.getDecoderConfig(),
      videoTrack.canDecode(),
      videoTrack.computePacketStats(120).catch(() => null),
    ]);

    let audioCodec = null;
    let audioCodecString: string | null = null;
    let sampleRate: number | null = null;
    let channels: number | null = null;
    let canDecodeAudio = true;

    if (audioTrack) {
      [audioCodec, audioCodecString, sampleRate, channels, canDecodeAudio] = await Promise.all([
        audioTrack.getCodec(),
        audioTrack.getCodecParameterString(),
        audioTrack.getSampleRate(),
        audioTrack.getNumberOfChannels(),
        audioTrack.canDecode(),
      ]);
    }

    const fps =
      packetStats && Number.isFinite(packetStats.averagePacketRate) && packetStats.averagePacketRate > 0
        ? Math.round(packetStats.averagePacketRate * 100) / 100
        : null;

    const durationSec = Math.round((duration || 0) * 1000) / 1000;

    return {
      id,
      file,
      fileHandle,
      name: file.name,
      sizeBytes: file.size,
      durationSec,
      trimStart: 0,
      trimEnd: durationSec,
      formatName: format.name,
      videoCodec,
      videoCodecString,
      width: displayWidth,
      height: displayHeight,
      fps,
      videoDescriptionHex: toHex(videoDecoderConfig?.description),
      hasAudio: audioTrack !== null,
      audioCodec,
      audioCodecString,
      sampleRate,
      channels,
      canDecodeVideo,
      canDecodeAudio,
    };
  } finally {
    input.dispose();
  }
}

export function analyzeCompatibility(clips: ClipMetadata[]): CompatibilityReport {
  if (clips.length === 0) {
    return {
      canPacketCopy: false,
      referenceIndex: 0,
      referenceName: '',
      mismatchedIndices: [],
      reasons: ['No videos added.'],
    };
  }

  let refIdx = 0;
  for (let i = 1; i < clips.length; i++) {
    const curDur = Math.max(0, clips[i].trimEnd - clips[i].trimStart);
    const refDur = Math.max(0, clips[refIdx].trimEnd - clips[refIdx].trimStart);
    if (curDur > refDur) {
      refIdx = i;
    }
  }
  const ref = clips[refIdx];

  if (clips.length === 1) {
    return {
      canPacketCopy: true,
      referenceIndex: 0,
      referenceName: ref.name,
      mismatchedIndices: [],
      reasons: [],
    };
  }

  const mismatchedIndices: number[] = [];
  const reasons: string[] = [];

  for (let i = 0; i < clips.length; i++) {
    if (i === refIdx) continue;
    const c = clips[i];
    const diffs: string[] = [];

    if (c.videoCodec !== ref.videoCodec) {
      diffs.push(`video codec (${c.videoCodec ?? '?'} vs ${ref.videoCodec ?? '?'})`);
    } else if (c.videoCodecString !== ref.videoCodecString) {
      diffs.push(`video profile (${c.videoCodecString ?? '?'} vs ${ref.videoCodecString ?? '?'})`);
    } else if (c.videoDescriptionHex && ref.videoDescriptionHex && c.videoDescriptionHex !== ref.videoDescriptionHex) {
      diffs.push('codec parameter headers (SPS/PPS) differ');
    }

    if (c.width !== ref.width || c.height !== ref.height) {
      diffs.push(`resolution (${c.width}×${c.height} vs ${ref.width}×${ref.height})`);
    }

    if (c.hasAudio !== ref.hasAudio) {
      diffs.push('audio track presence mismatch');
    } else if (c.hasAudio && ref.hasAudio) {
      if (c.audioCodec !== ref.audioCodec) {
        diffs.push(`audio codec (${c.audioCodec ?? '?'} vs ${ref.audioCodec ?? '?'})`);
      }
      if (c.sampleRate !== ref.sampleRate) {
        diffs.push(`sample rate (${c.sampleRate}Hz vs ${ref.sampleRate}Hz)`);
      }
      if (c.channels !== ref.channels) {
        diffs.push(`channels (${c.channels}ch vs ${ref.channels}ch)`);
      }
    }

    if (diffs.length > 0) {
      mismatchedIndices.push(i);
      reasons.push(`#${i + 1} ${c.name}: ${diffs.join(', ')}`);
    }
  }

  return {
    canPacketCopy: mismatchedIndices.length === 0,
    referenceIndex: refIdx,
    referenceName: ref.name,
    mismatchedIndices,
    reasons,
  };
}
