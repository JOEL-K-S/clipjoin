import type {
  MixMode,
  OutputContainer,
  QualityPreset,
  TargetFps,
  TargetResolution,
} from '../types';

export type UiMode = 'simple' | 'advanced';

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

/** Parse persisted storage preference, falling back to viewport default when unset or invalid. */
export function resolveInitialUiMode(stored: string | null, isMobileViewport: boolean): UiMode {
  if (stored === 'simple' || stored === 'advanced') return stored;
  return defaultUiMode(isMobileViewport);
}

/**
 * In Simple mode exports always run clean Full Auto (MP4, avc3 enabled, match FPS,
 * high quality, no fade/loudness surprises) without overwriting saved Advanced choices.
 */
export function resolveExportConfig(uiMode: UiMode, adv: AdvancedExportState): AdvancedExportState {
  if (uiMode === 'simple') {
    return {
      mode: 'auto',
      container: 'mp4',
      targetResolution: 'auto',
      targetFps: 'match',
      quality: 'high',
      matchLoudness: false,
      fadeSec: 0,
      inbandHeaders: true,
      embedCaptions: true,
    };
  }
  return adv;
}
