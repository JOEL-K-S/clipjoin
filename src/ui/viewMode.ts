import type {
  AudioFormat,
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

export type { AudioFormat };

/** Parse a persisted audio format, defaulting to MP3 (plays everywhere). */
export function resolveAudioFormat(stored: string | null | undefined): AudioFormat {
  return stored === 'm4a' ? 'm4a' : 'mp3';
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
  /** Export only the sound; shape/container/resolution don't apply. */
  audioOnly?: boolean;
  /** Audio-only file format: MP3 (default) or M4A. */
  audioFormat?: AudioFormat;
  /**
   * Easy mode only: guarantee the output is exactly the chosen format +
   * quality size (1080 tier by default; 1440/4K when the user picks
   * original quality), re-encoding when needed.
   */
  forceExactResolution?: boolean;
}

/** Exact output dimensions for an Easy format at the default 1080 tier. */
export function easyFormatDimensions(format: EasyFormat): { width: number; height: number } {
  return easyQualityDimensions(format, '1080');
}

/**
 * Export quality tiers for Easy mode, named by short side. The Preview
 * screen only offers a choice when the highest-resolution source clip is
 * above 1080-class; 1080 stays the default (smaller & faster), and the
 * high option keeps the source class, capped at 4K.
 */
export type EasyQualityTier = '1080' | '1440' | '4k';
/** What the user picked: the 1080 default, or the source's original class. */
export type EasyQualityChoice = '1080' | 'original';

const TIER_RANK: Record<EasyQualityTier, number> = { '1080': 0, '1440': 1, '4k': 2 };

/**
 * Resolution class of one clip, orientation-independent: 3840x2160 and
 * 2160x3840 are both 4K; 2560x1440 / 1440x2560 are 1440; 1920x1080 /
 * 1080x1920 and anything smaller is 1080. Short and long sides are judged
 * separately (near-tier sizes round up to their class) and the higher
 * verdict wins, so e.g. ultrawide 2560x1080 counts as 1440-class.
 * Sources above 4K cap at the 4k tier.
 */
export function clipQualityTier(width: number | null, height: number | null): EasyQualityTier {
  if (!width || !height) return '1080';
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  if (short >= 2000 || long >= 3600) return '4k';
  if (short >= 1400 || long >= 2500) return '1440';
  return '1080';
}

/** Highest quality tier across the queue's video clips (audio files ignored). */
export function highestQualityTier(
  clips: ReadonlyArray<{ width: number | null; height: number | null }>,
): EasyQualityTier {
  let best: EasyQualityTier = '1080';
  for (const c of clips) {
    const tier = clipQualityTier(c.width, c.height);
    if (TIER_RANK[tier] > TIER_RANK[best]) best = tier;
  }
  return best;
}

/** True when some video clip sits below the tier (it will be enlarged). */
export function someClipsBelowTier(
  clips: ReadonlyArray<{ width: number | null; height: number | null }>,
  tier: EasyQualityTier,
): boolean {
  return clips.some(
    (c) => c.width && c.height && TIER_RANK[clipQualityTier(c.width, c.height)] < TIER_RANK[tier],
  );
}

/** True when a source exceeds 4K, so original quality is capped at 4K. */
export function sourceExceeds4k(
  clips: ReadonlyArray<{ width: number | null; height: number | null }>,
): boolean {
  return clips.some(
    (c) =>
      c.width !== null &&
      c.height !== null &&
      (Math.min(c.width, c.height) > 2160 || Math.max(c.width, c.height) > 3840),
  );
}

/** Exact output dimensions for a format at a quality tier (16:9 / 9:16). */
export function easyQualityDimensions(
  format: EasyFormat,
  tier: EasyQualityTier,
): { width: number; height: number } {
  const short = tier === '4k' ? 2160 : tier === '1440' ? 1440 : 1080;
  const long = tier === '4k' ? 3840 : tier === '1440' ? 2560 : 1920;
  return format === 'portrait' ? { width: short, height: long } : { width: long, height: short };
}

/** Engine target for a format at a quality tier. */
export function easyQualityTargetResolution(
  format: EasyFormat,
  tier: EasyQualityTier,
): TargetResolution {
  return `${format}-${tier}` as TargetResolution;
}

/** Display label for a tier: 4K / 1440 / 1080. */
export function qualityTierLabel(tier: EasyQualityTier): string {
  return tier === '4k' ? '4K' : tier;
}

/** Parse a persisted quality choice, defaulting to 1080. */
export function resolveEasyQualityChoice(stored: string | null | undefined): EasyQualityChoice {
  return stored === 'original' ? 'original' : '1080';
}

/**
 * The tier an export actually uses: original quality follows the highest
 * source class; the 1080 choice (and any queue at/below 1080-class)
 * exports at 1080 exactly as before this feature existed.
 */
export function effectiveEasyQualityTier(
  choice: EasyQualityChoice,
  highest: EasyQualityTier,
): EasyQualityTier {
  return choice === 'original' ? highest : '1080';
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

/** Parse the persisted "user has opened the thumbnail editor" flag. */
export function resolveThumbnailEditLearned(stored: string | null | undefined): boolean {
  return stored === '1';
}

/**
 * First-time teaching for thumbnail editing: show the "Tap a video to
 * trim it" hint (and pulse the first thumbnail) only until the user has
 * opened the focused editor once, and only when there is a thumbnail to
 * tap. Busy state suppresses the pulse, not the hint text.
 */
export function shouldShowThumbnailEditHint(learned: boolean, clipCount: number): boolean {
  return !learned && clipCount > 0;
}

/** Parse the persisted "user has reordered clips once" flag. */
export function resolveReorderLearned(stored: string | null | undefined): boolean {
  return stored === '1';
}

/**
 * First-time teaching for reordering: show the "Drag ⋮⋮ or use ↑ ↓ to
 * reorder" hint on the Edit screen only until the user reorders once, and
 * only when there is something to reorder (2+ clips). Sequenced after the
 * thumbnail-edit hint so the two never stack: while that one is showing,
 * this one waits its turn.
 */
export function shouldShowReorderHint(
  reorderLearned: boolean,
  clipCount: number,
  thumbnailHintShowing: boolean,
): boolean {
  return !reorderLearned && clipCount >= 2 && !thumbnailHintShowing;
}

/**
 * Visual order (original indices) while clip `from` is dragged to slot
 * `to`: every other clip keeps its relative order and shifts by one slot.
 */
export function reorderVisualOrder(count: number, from: number, to: number): number[] {
  const order = Array.from({ length: count }, (_, i) => i);
  if (from < 0 || from >= count || to < 0 || to >= count || from === to) return order;
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  return order;
}

/**
 * Which slot a dragged clip belongs in: the slot whose centre is nearest
 * the dragged clip's centre. Works for the Easy card grid and the Advanced
 * list alike, since it only looks at slot centres.
 */
export function reorderTargetIndex(
  slotCenters: ReadonlyArray<{ x: number; y: number }>,
  draggedCenter: { x: number; y: number },
  from: number,
): number {
  let best = from;
  let bestDist = Infinity;
  slotCenters.forEach((center, i) => {
    const dx = center.x - draggedCenter.x;
    const dy = center.y - draggedCenter.y;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  });
  return best;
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
  easyQualityTier: EasyQualityTier = '1080',
  audioFormat: AudioFormat = 'mp3',
): AdvancedExportState {
  if (uiMode === 'simple') {
    return {
      mode: 'auto',
      container: 'mp4',
      targetResolution: easyQualityTargetResolution(easyFormat, easyQualityTier),
      targetFps: 'match',
      quality: 'high',
      matchLoudness: false,
      fadeSec: 0,
      inbandHeaders: true,
      embedCaptions: true,
      forceExactResolution: true,
      audioOnly: outputKind === 'audio',
      audioFormat,
    };
  }
  return { ...adv, audioOnly: outputKind === 'audio', audioFormat };
}
