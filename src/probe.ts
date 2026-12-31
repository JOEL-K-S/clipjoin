import { ALL_FORMATS, BlobSource, Input } from 'mediabunny';
import { inbandMismatch } from './engine/inband';
import { keptDuration } from './trimRanges';
import type { ClipMetadata, CompatibilityReport, DiffTag, ProfileSummary } from './types';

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

function trimmedClipDuration(c: ClipMetadata): number {
  return keptDuration(c);
}

function buildProfileKey(c: ClipMetadata): string {
  const fpsBucket = c.fps ? Math.round(c.fps) : 0;
  return [
    c.videoCodec ?? '?',
    c.width ?? 0,
    c.height ?? 0,
    fpsBucket,
    c.hasAudio ? `${c.audioCodec ?? '?'}@${c.sampleRate ?? 0}x${c.channels ?? 0}` : 'silent',
  ].join('|');
}

function buildProfileLabel(c: ClipMetadata): string {
  if (!c.width && !c.height) {
    const audio = c.hasAudio
      ? `${(c.audioCodec ?? 'audio').toUpperCase()} ${c.sampleRate ? `${Math.round(c.sampleRate / 100) / 10}kHz` : ''}`
      : 'Silent';
    return `AUDIO · ${audio}`;
  }
  const codec = (c.videoCodec ?? '?').toUpperCase();
  const res = `${c.width ?? '?'}×${c.height ?? '?'}`;
  const fps = c.fps ? `${Math.round(c.fps * 100) / 100}fps` : '?fps';
  const audio = c.hasAudio
    ? `${(c.audioCodec ?? 'audio').toUpperCase()} ${c.sampleRate ? `${Math.round(c.sampleRate / 100) / 10}kHz` : ''}`
    : 'Silent';
  return `${codec} ${res} · ${fps} · ${audio}`;
}

/** Start of the error raised for containers Mediabunny cannot read. */
export const UNSUPPORTED_FORMAT_PREFIX = 'Unsupported or unreadable media format';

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
      throw new Error(`${UNSUPPORTED_FORMAT_PREFIX}: ${file.name}`);
    }

    const format = await input.getFormat();
    const videoTrack = await input.getPrimaryVideoTrack();
    const audioTrack = await input.getPrimaryAudioTrack();
    if (!videoTrack && !audioTrack) {
      throw new Error(`No video or audio track found in ${file.name}`);
    }

    let duration = await input.getDurationFromMetadata();
    if (duration === null || !Number.isFinite(duration) || duration <= 0) {
      duration = await input.computeDuration();
    }

    if (!videoTrack && audioTrack) {
      // Pure audio file (mp3/m4a/wav/ogg/flac…): no picture, sound only.
      const [audioCodec, audioCodecString, sampleRate, channels, canDecodeAudio] =
        await Promise.all([
          audioTrack.getCodec(),
          audioTrack.getCodecParameterString(),
          audioTrack.getSampleRate(),
          audioTrack.getNumberOfChannels(),
          audioTrack.canDecode(),
        ]);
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
        videoCodec: null,
        videoCodecString: null,
        width: null,
        height: null,
        fps: null,
        videoDescriptionHex: null,
        hasAudio: true,
        audioCodec,
        audioCodecString,
        sampleRate,
        channels,
        canDecodeVideo: false,
        canDecodeAudio,
      };
    }
    if (!videoTrack) {
      throw new Error(`No video track found in ${file.name}`);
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
      canCopyVideo: false,
      audioMatches: false,
      inbandVideoOk: false,
      inbandReason: null,
      referenceIndex: 0,
      referenceName: '',
      mismatchedIndices: [],
      clipDiffs: {},
      profiles: [],
      reasons: ['No videos added.'],
    };
  }

  // Group clips into profiles and rank by longest total trimmed duration (tie-break: clipCount)
  const groupMap = new Map<string, { label: string; indices: number[]; totalDur: number }>();
  clips.forEach((c, idx) => {
    const key = buildProfileKey(c);
    const dur = trimmedClipDuration(c);
    const existing = groupMap.get(key);
    if (existing) {
      existing.indices.push(idx);
      existing.totalDur += dur;
    } else {
      groupMap.set(key, { label: buildProfileLabel(c), indices: [idx], totalDur: dur });
    }
  });

  const sortedGroups = Array.from(groupMap.entries()).sort(([, a], [, b]) => {
    if (Math.abs(b.totalDur - a.totalDur) > 0.01) return b.totalDur - a.totalDur;
    return b.indices.length - a.indices.length;
  });

  // Reference clip = longest single clip inside the dominant profile
  const dominantIndices = sortedGroups[0][1].indices;
  let refIdx = dominantIndices[0];
  for (const idx of dominantIndices) {
    if (trimmedClipDuration(clips[idx]) > trimmedClipDuration(clips[refIdx])) {
      refIdx = idx;
    }
  }
  const ref = clips[refIdx];

  const profiles: ProfileSummary[] = sortedGroups.map(([profileKey, g], groupIdx) => ({
    profileKey,
    label: g.label,
    clipIndices: g.indices,
    clipCount: g.indices.length,
    totalDurationSec: g.totalDur,
    isDominant: groupIdx === 0,
    matchesDominantSpsPps: g.indices.every((idx) => {
      const c = clips[idx];
      return (
        !c.videoDescriptionHex ||
        !ref.videoDescriptionHex ||
        c.videoDescriptionHex === ref.videoDescriptionHex
      );
    }),
  }));

  if (clips.length === 1) {
    return {
      canPacketCopy: true,
      canCopyVideo: true,
      audioMatches: true,
      inbandVideoOk: true,
      inbandReason: null,
      referenceIndex: 0,
      referenceName: ref.name,
      mismatchedIndices: [],
      clipDiffs: {},
      profiles,
      reasons: [],
    };
  }

  const mismatchedIndices: number[] = [];
  const clipDiffs: Record<number, DiffTag[]> = {};
  const reasons: string[] = [];

  for (let i = 0; i < clips.length; i++) {
    if (i === refIdx) continue;
    const c = clips[i];
    const diffs: string[] = [];
    const tags = new Set<DiffTag>();

    if (c.videoCodec !== ref.videoCodec) {
      diffs.push(`video codec (${c.videoCodec ?? '?'} vs ${ref.videoCodec ?? '?'})`);
      tags.add('Codec');
    } else if (c.videoCodecString !== ref.videoCodecString) {
      diffs.push(`video profile (${c.videoCodecString ?? '?'} vs ${ref.videoCodecString ?? '?'})`);
      tags.add('Codec');
    } else if (
      c.videoDescriptionHex &&
      ref.videoDescriptionHex &&
      c.videoDescriptionHex !== ref.videoDescriptionHex
    ) {
      diffs.push('codec parameter headers (SPS/PPS) differ');
      tags.add('SPS/PPS');
    }

    if (c.width !== ref.width || c.height !== ref.height) {
      diffs.push(`resolution (${c.width}×${c.height} vs ${ref.width}×${ref.height})`);
      tags.add('Res');
    }

    if (c.fps && ref.fps && Math.abs(c.fps - ref.fps) > 1.0) {
      diffs.push(`frame rate (${c.fps} fps vs ${ref.fps} fps)`);
      tags.add('FPS');
    }

    if (c.hasAudio !== ref.hasAudio) {
      diffs.push('audio track presence mismatch');
      tags.add('Audio');
    } else if (c.hasAudio && ref.hasAudio) {
      if (c.audioCodec !== ref.audioCodec) {
        diffs.push(`audio codec (${c.audioCodec ?? '?'} vs ${ref.audioCodec ?? '?'})`);
        tags.add('Audio');
      }
      if (c.sampleRate !== ref.sampleRate) {
        diffs.push(`sample rate (${c.sampleRate}Hz vs ${ref.sampleRate}Hz)`);
        tags.add('Audio');
      }
      if (c.channels !== ref.channels) {
        diffs.push(`channels (${c.channels}ch vs ${ref.channels}ch)`);
        tags.add('Audio');
      }
    }

    if (diffs.length > 0) {
      mismatchedIndices.push(i);
      clipDiffs[i] = Array.from(tags);
      reasons.push(`#${i + 1} ${c.name}: ${diffs.join(', ')}`);
    }
  }

  // Video differences that in-band H.264 headers can bridge (different SPS/PPS or level).
  let inbandReason: string | null = null;
  for (const i of mismatchedIndices) {
    if (clipDiffs[i].every((tag) => tag === 'Audio')) continue;
    const why = inbandMismatch(ref, clips[i]);
    if (why) {
      inbandReason = `${clips[i].name}: ${why}`;
      break;
    }
  }

  return {
    canPacketCopy: mismatchedIndices.length === 0,
    canCopyVideo: mismatchedIndices.every((i) => clipDiffs[i].every((tag) => tag === 'Audio')),
    audioMatches: mismatchedIndices.every((i) => !clipDiffs[i].includes('Audio')),
    inbandVideoOk: inbandReason === null,
    inbandReason,
    referenceIndex: refIdx,
    referenceName: ref.name,
    mismatchedIndices,
    clipDiffs,
    profiles,
    reasons,
  };
}
