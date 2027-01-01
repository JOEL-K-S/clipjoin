import type { AudioCodec, VideoCodec } from 'mediabunny';

export type MixMode = 'auto' | 'copy' | 'reencode';
export type OutputContainer = 'mp4' | 'mkv';
export type TargetResolution =
  | 'auto'
  | '1080p'
  | '720p'
  | '4k'
  /** Easy mode Portrait: exactly 1080x1920 (9:16). */
  | 'portrait-1080'
  /** Easy mode Landscape: exactly 1920x1080 (16:9). */
  | 'landscape-1080'
  /** Easy mode Portrait at original 1440-class quality: exactly 1440x2560. */
  | 'portrait-1440'
  /** Easy mode Landscape at original 1440-class quality: exactly 2560x1440. */
  | 'landscape-1440'
  /** Easy mode Portrait at original 4K quality: exactly 2160x3840. */
  | 'portrait-4k'
  /** Easy mode Landscape at original 4K quality: exactly 3840x2160. */
  | 'landscape-4k';
export type TargetFps = 'match' | '24' | '30' | '60' | 'vfr';
export type QualityPreset = 'compact' | 'balanced' | 'high';
/** Audio-only export format: MP3 (plays everywhere) or M4A (AAC, smaller). */
export type AudioFormat = 'mp3' | 'm4a';
export type DiffTag = 'Codec' | 'SPS/PPS' | 'Res' | 'FPS' | 'Audio';

/** A single subtitle cue stored in its source clip's timeline (seconds). */
export interface CaptionCue {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
}

/** A [start, end) part of a clip to keep, in seconds from the clip's start. */
export interface TrimRange {
  start: number;
  end: number;
}

export interface ClipMetadata {
  id: string;
  file: File;
  fileHandle?: FileSystemFileHandle;
  name: string;
  sizeBytes: number;
  durationSec: number;
  /** First kept range. Older code paths and the engines only look at this pair. */
  trimStart: number;
  trimEnd: number;
  /** Further kept ranges after the first, sorted and non-overlapping. */
  extraRanges?: TrimRange[];
  formatName: string;
  videoCodec: VideoCodec | null;
  videoCodecString: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoDescriptionHex: string | null;
  hasAudio: boolean;
  audioCodec: AudioCodec | null;
  audioCodecString: string | null;
  sampleRate: number | null;
  channels: number | null;
  canDecodeVideo: boolean;
  canDecodeAudio: boolean;
  normalizedTargetKey?: string;
  /**
   * Original file identity when this clip is an on-device conversion of it
   * (e.g. Dolby audio fixed to AAC). The converted file has no file handle,
   * so session resume asks the user to locate the original by this
   * name/size, then offers the conversion again.
   */
  sourceName?: string;
  sourceSizeBytes?: number;
  /**
   * OPFS temp-file name when this clip is a large-file (>2 GB) audio-fix
   * conversion streamed to disk. Deleted when the clip leaves the project;
   * never persisted in the session (resume locates the original instead).
   */
  opfsTempName?: string;
  /** Per-clip manual audio gain in dB (-24 to +12). Undefined or 0 = unity (0 dB). */
  audioGainDb?: number;
  /** True when the clip's audio track should be silenced during mix. */
  audioMuted?: boolean;
  /** Editable speech captions tied to the source clip's timestamps (0..durationSec). */
  captions?: CaptionCue[];
}

export interface ProfileSummary {
  profileKey: string;
  label: string;
  clipIndices: number[];
  clipCount: number;
  totalDurationSec: number;
  isDominant: boolean;
  matchesDominantSpsPps: boolean;
}

export interface CompatibilityReport {
  canPacketCopy: boolean;
  /** True when every difference is audio-only, so video can still be packet-copied. */
  canCopyVideo: boolean;
  /** True when no clip's audio differs from the reference. */
  audioMatches: boolean;
  /**
   * True when every video difference can be bridged by in-band H.264 headers
   * (avc3 in MP4, in-band SPS/PPS in MKV): only the SPS/PPS or level differ.
   */
  inbandVideoOk: boolean;
  /** Why in-band headers can't help, when `inbandVideoOk` is false. */
  inbandReason: string | null;
  referenceIndex: number;
  referenceName: string;
  mismatchedIndices: number[];
  clipDiffs: Record<number, DiffTag[]>;
  profiles: ProfileSummary[];
  reasons: string[];
}

export interface GpuCapabilities {
  adapterName: string | null;
  vendor: string | null;
  isHardwareLikely: boolean;
  supportedHardwareCodecs: VideoCodec[];
  optimusHint: boolean;
}

export interface MixProgress {
  phase: 'preparing' | 'copying' | 'reencoding' | 'finalizing' | 'done' | 'cancelled' | 'error';
  percent: number;
  stage: string;
  elapsedSec: number;
  etaSec: number | null;
  speedMultiplier: number | null;
  bytesWritten: number;
}

/** Where one input clip (or trim part) landed in the output timeline. */
export interface MixSegment {
  clipId: string;
  startSec: number;
  endSec: number;
}

/**
 * copy: everything packet-copied. audio: video packet-copied, audio re-encoded.
 * reencode: everything decoded and re-encoded.
 * audio-only: no video track at all; the trimmed sequence as an audio file.
 */
export type UsedMode = 'copy' | 'audio' | 'reencode' | 'audio-only';

export interface MixResult {
  usedMode: UsedMode;
  fileName: string;
  bytesWritten: number;
  elapsedSec: number;
  blob?: Blob;
  streamedToDisk: boolean;
  /** Actual output start/end of each input segment (after keyframe snapping). */
  segments?: MixSegment[];
  /** True when the video was joined with in-band headers (avc3 / in-band SPS/PPS). */
  inbandHeaders?: boolean;
  /** True when a soft WebVTT caption track was embedded into the container. */
  hasEmbeddedCaptions?: boolean;
}

/** Structured telemetry emitted by the mixing engine (main thread or worker). */
export interface TelemetryPayload {
  event: string;
  level?: 'info' | 'warn' | 'error';
  timings?: Record<string, number | string | boolean | null>;
  context?: Record<string, unknown>;
  error?: unknown;
}

export type TelemetryCallback = (payload: TelemetryPayload) => void;
