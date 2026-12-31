import { QUALITY_HIGH, QUALITY_LOW, QUALITY_MEDIUM, type Quality, type VideoCodec } from 'mediabunny';
import type { ClipMetadata, MixProgress, QualityPreset, TargetFps, TargetResolution } from '../types';
import { undecodableAudioMessage, undecodableVideoMessage } from './codecHelp';

export function makeEven(n: number): number {
  const rounded = Math.round(n);
  return rounded % 2 === 0 ? rounded : rounded + 1;
}

export function resolveQuality(preset: QualityPreset): Quality {
  if (preset === 'compact') return QUALITY_LOW;
  if (preset === 'balanced') return QUALITY_MEDIUM;
  return QUALITY_HIGH;
}

const EXACT_RESOLUTIONS: Partial<Record<TargetResolution, { width: number; height: number }>> = {
  'portrait-1080': { width: 1080, height: 1920 },
  'landscape-1080': { width: 1920, height: 1080 },
  'portrait-1440': { width: 1440, height: 2560 },
  'landscape-1440': { width: 2560, height: 1440 },
  'portrait-4k': { width: 2160, height: 3840 },
  'landscape-4k': { width: 3840, height: 2160 },
};

export function resolveTargetResolution(
  ref: ClipMetadata,
  targetResolution: TargetResolution,
): { width: number; height: number } {
  const exact = EXACT_RESOLUTIONS[targetResolution];
  if (exact) return { ...exact };
  if (targetResolution === '1080p') return { width: 1920, height: 1080 };
  if (targetResolution === '720p') return { width: 1280, height: 720 };
  if (targetResolution === '4k') return { width: 3840, height: 2160 };
  return {
    width: makeEven(ref.width || 1920),
    height: makeEven(ref.height || 1080),
  };
}

/**
 * The guaranteed output size for an Easy-mode format target, or null when the
 * target is a plain Advanced preset (no exact-size guarantee is promised).
 * Contain-fit letterboxing applies at every tier; clips are never cropped,
 * and packet-copy stays allowed when every clip already matches exactly.
 */
export function exactResolutionForTarget(
  targetResolution: TargetResolution,
): { width: number; height: number } | null {
  const exact = EXACT_RESOLUTIONS[targetResolution];
  return exact ? { ...exact } : null;
}

export function resolveTargetFps(ref: ClipMetadata, targetFps: TargetFps): number | null {
  if (targetFps === 'vfr') return null;
  if (targetFps === '24') return 24;
  if (targetFps === '30') return 30;
  if (targetFps === '60') return 60;
  if (ref.fps && Number.isFinite(ref.fps) && ref.fps > 1) {
    return Math.round(Math.min(120, Math.max(15, ref.fps)) * 100) / 100;
  }
  return 30;
}

export async function resolveMatchingFullCodecString(
  selectedCodec: VideoCodec,
  refVideoCodec: VideoCodec | null,
  refCodecString: string | null,
  width: number,
  height: number,
  framerate: number,
  preferHardware: boolean,
): Promise<string | undefined> {
  if (selectedCodec !== refVideoCodec || !refCodecString || typeof VideoEncoder === 'undefined') {
    return undefined;
  }

  const candidates = [refCodecString];
  if (selectedCodec === 'avc') {
    const match = refCodecString.match(/^avc1\.([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    if (match) {
      const profileHex = match[1].toLowerCase();
      const levelHex = match[3].toLowerCase();
      const cleanVariant = `avc1.${profileHex}00${levelHex}`;
      if (!candidates.includes(cleanVariant)) candidates.push(cleanVariant);
    }
  }

  for (const codec of candidates) {
    try {
      const res = await VideoEncoder.isConfigSupported({
        codec,
        width: makeEven(width),
        height: makeEven(height),
        bitrate: 4_000_000,
        framerate,
        hardwareAcceleration: preferHardware ? 'prefer-hardware' : 'no-preference',
      });
      if (res.supported) return codec;
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

export function effectiveClipDuration(clip: ClipMetadata): number {
  const start = Math.max(0, clip.trimStart || 0);
  const end = Math.min(clip.durationSec, clip.trimEnd > 0 ? clip.trimEnd : clip.durationSec);
  return Math.max(0.05, end - start);
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Mixing cancelled by user.', 'AbortError');
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export function assertClipDecodable(clip: ClipMetadata): void {
  if (!clip.canDecodeVideo) {
    throw new Error(undecodableVideoMessage(clip));
  }
  if (clip.hasAudio && !clip.canDecodeAudio) {
    throw new Error(undecodableAudioMessage(clip));
  }
}

export function wrapStageError(stage: string, clip: ClipMetadata, err: unknown): Error {
  if (isAbortError(err)) return err as Error;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.startsWith('[')) return err instanceof Error ? err : new Error(msg);
  const codec = clip.videoCodecString ?? clip.videoCodec ?? '?';
  return new Error(`[${stage}] ${clip.name} (${codec}): ${msg}`);
}

/**
 * Re-encode a single mismatched clip to match the dominant reference clip's codec,
 * resolution, FPS, and audio settings while preserving trim points.
 */

export function makeProgressEmitter(
  startMs: number,
  totalDuration: number,
  getBytesWritten: () => number,
  onProgress?: (progress: MixProgress) => void,
) {
  return (phase: MixProgress['phase'], percent: number, stage: string, processedSec: number) => {
    const elapsedSec = (performance.now() - startMs) / 1000;
    const speedMultiplier = elapsedSec > 0.25 && processedSec > 0 ? processedSec / elapsedSec : null;
    const remainingSec =
      speedMultiplier && speedMultiplier > 0
        ? Math.max(0, (totalDuration - processedSec) / speedMultiplier)
        : null;
    onProgress?.({
      phase,
      percent: Math.max(0, Math.min(100, percent)),
      stage,
      elapsedSec,
      etaSec: remainingSec,
      speedMultiplier,
      bytesWritten: getBytesWritten(),
    });
  };
}
