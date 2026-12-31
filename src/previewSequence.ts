import { clipGainLinear } from './engine/preflight';
import { getRanges } from './trimRanges';
import type { ClipMetadata } from './types';

/** The clip fields the final preview needs (kept narrow so it is easy to test). */
export type PreviewClip = Pick<
  ClipMetadata,
  | 'id'
  | 'name'
  | 'durationSec'
  | 'trimStart'
  | 'trimEnd'
  | 'extraRanges'
  | 'hasAudio'
  | 'audioGainDb'
  | 'audioMuted'
>;

/** One kept part of one clip, placed on the finished video's timeline. */
export interface PreviewSegment {
  clipId: string;
  clipName: string;
  clipIndex: number;
  partIndex: number;
  /** Source-time bounds inside the clip file, in seconds. */
  start: number;
  end: number;
  duration: number;
  /** Where this part starts in the finished video, in seconds. */
  offset: number;
  /** Playback volume for a <video> element: gain clamped to 0..1, 0 when muted/silent. */
  volume: number;
}

/**
 * Flatten the queue into the exact sequence the export will contain:
 * clips in order, only their kept ranges, multi-range clips part by part.
 */
export function buildPreviewSequence(clips: PreviewClip[]): PreviewSegment[] {
  const segments: PreviewSegment[] = [];
  let offset = 0;
  clips.forEach((clip, clipIndex) => {
    const volume = Math.min(1, Math.max(0, clipGainLinear(clip)));
    getRanges(clip as ClipMetadata).forEach((range, partIndex) => {
      const start = Math.min(Math.max(0, range.start), clip.durationSec);
      const end = Math.min(Math.max(0, range.end), clip.durationSec);
      const duration = end - start;
      if (duration < 0.05) return;
      segments.push({
        clipId: clip.id,
        clipName: clip.name,
        clipIndex,
        partIndex,
        start,
        end,
        duration,
        offset,
        volume,
      });
      offset += duration;
    });
  });
  return segments;
}

/** Total length of the finished video, in seconds. */
export function previewTotalDuration(segments: PreviewSegment[]): number {
  const last = segments[segments.length - 1];
  return last ? last.offset + last.duration : 0;
}

/** How far into the finished video a source time inside one segment is. */
export function previewElapsedAt(
  segments: PreviewSegment[],
  segmentIndex: number,
  sourceTimeSec: number,
): number {
  const segment = segments[segmentIndex];
  if (!segment) return previewTotalDuration(segments);
  const inside = Math.min(segment.duration, Math.max(0, sourceTimeSec - segment.start));
  return segment.offset + inside;
}

/**
 * Inverse of previewElapsedAt, for the seeker: which segment a point on the
 * finished-video timeline falls in, and the source time inside that clip.
 * Clamped to the sequence; the exact end maps to the last segment's end.
 */
export function previewSegmentAtTime(
  segments: PreviewSegment[],
  elapsedSec: number,
): { index: number; sourceTime: number } | null {
  if (segments.length === 0) return null;
  const total = previewTotalDuration(segments);
  const at = Math.min(total, Math.max(0, elapsedSec));
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (at < seg.offset + seg.duration || i === segments.length - 1) {
      return { index: i, sourceTime: seg.start + Math.min(seg.duration, at - seg.offset) };
    }
  }
  return null;
}

/** 0..1 progress through one segment at a source time. */
export function previewSegmentProgress(segment: PreviewSegment, sourceTimeSec: number): number {
  if (segment.duration <= 0) return 1;
  return Math.min(1, Math.max(0, (sourceTimeSec - segment.start) / segment.duration));
}
