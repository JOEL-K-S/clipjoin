import type {
  MixMode,
  OutputContainer,
  QualityPreset,
  TargetFps,
  TargetResolution,
} from '../types';

export type UiMode = 'simple' | 'advanced';

/** Easy-mode output shape: Portrait 9:16 for phones/Reels, Landscape 16:9 for TV/YouTube. */
export type EasyFormat = 'portrait' | 'landscape';

/**
 * What the export makes: the video, or just its sound. Chosen at the end
 * (Preview screen / Advanced Export settings), never at the start — the
 * add/trim journey is identical either way.
 */
export type OutputKind = 'video' | 'audio';

/** Parse a persisted output kind, defaulting to Video. */
export function resolveOutputKind(stored: string | null | undefined): OutputKind {
  return stored === 'audio' ? 'audio' : 'video';
}

/**
 * Smart format default: when the first video clip lands in a Video project
 * and the user hasn't picked a shape themselves, match the clip — Portrait
 * for tall clips, Landscape otherwise. A manual switch always wins and
 * stops further guessing for that project. Null when shape is unknown
 * (audio files), meaning "leave the current format alone".
 */
export function guessEasyFormat(width: number, height: number): EasyFormat | null {
  if (!width || !height) return null;
  return height > width ? 'portrait' : 'landscape';
}

export interface AdvancedExportState {
  mode: MixMode;
  container: OutputContainer;
  targetResolution: TargetResolution;
  targetFps: TargetFps;
  quality: QualityPreset;
  matchLoudness: boolean;
  fadeSec: number;
  inbandHeaders: boolean;
  embedCaptions: boolean;
  /** Export only the sound (.m4a/.ogg); shape/container/resolution don't apply. */
  audioOnly?: boolean;
  /**
   * Easy mode only: guarantee the output is exactly the format's size
   * (1080x1920 portrait / 1920x1080 landscape), re-encoding when needed.
   */
  forceExactResolution?: boolean;
}

/** Exact output dimensions for an Easy format. */
export function easyFormatDimensions(format: EasyFormat): { width: number; height: number } {
  return format === 'portrait' ? { width: 1080, height: 1920 } : { width: 1920, height: 1080 };
}

/** Parse a persisted Easy format, defaulting to Landscape. */
export function resolveEasyFormat(stored: string | null): EasyFormat {
  return stored === 'portrait' ? 'portrait' : 'landscape';
}

/**
 * First-time visitors always start in Easy (simple) mode, on every viewport.
 * Advanced is one tap away, and a stored preference always wins.
 * The viewport argument is kept so callers/tests don't churn if this ever
 * needs to become viewport-aware again.
 */
export function defaultUiMode(_isMobileViewport: boolean): UiMode {
  return 'simple';
}

/**
 * Accidental-tap guard: only leaving Easy for Advanced asks first, and only
 * until the user ticks "Don't ask again". Returning to Easy, re-tapping the
 * current mode, and loading with a stored Advanced preference never prompt.
 */
export function shouldPromptAdvanced(current: UiMode, target: UiMode, dontAskAgain: boolean): boolean {
  return current === 'simple' && target === 'advanced' && !dontAskAgain;
}

/** Parse persisted storage preference, falling back to viewport default when unset or invalid. */
export function resolveInitialUiMode(stored: string | null, isMobileViewport: boolean): UiMode {
  if (stored === 'simple' || stored === 'advanced') return stored;
  return defaultUiMode(isMobileViewport);
}

/**
 * In Easy mode exports run clean Full Auto (MP4, avc3 enabled, match FPS,
 * high quality, no fade/loudness surprises) at exactly the chosen format
 * size, without overwriting saved Advanced choices.
 */
export function resolveExportConfig(
  uiMode: UiMode,
  adv: AdvancedExportState,
  easyFormat: EasyFormat = 'landscape',
  outputKind: OutputKind = 'video',
): AdvancedExportState {
  if (uiMode === 'simple') {
    return {
      mode: 'auto',
      container: 'mp4',
      targetResolution: easyFormat === 'portrait' ? 'portrait-1080' : 'landscape-1080',
      targetFps: 'match',
      quality: 'high',
      matchLoudness: false,
      fadeSec: 0,
      inbandHeaders: true,
      embedCaptions: true,
      forceExactResolution: true,
      audioOnly: outputKind === 'audio',
    };
  }
  return { ...adv, audioOnly: outputKind === 'audio' };
}
