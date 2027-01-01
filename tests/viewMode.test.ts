import { describe, expect, it } from 'vitest';
import {
  clipQualityTier,
  defaultUiMode,
  easyFormatDimensions,
  easyQualityDimensions,
  easyQualityTargetResolution,
  effectiveEasyQualityTier,
  guessEasyFormat,
  highestQualityTier,
  qualityTierLabel,
  resolveEasyFormat,
  resolveEasyQualityChoice,
  resolveExportConfig,
  resolveInitialUiMode,
  reorderTargetIndex,
  reorderVisualOrder,
  resolveAudioFormat,
  resolveOutputKind,
  resolveReorderLearned,
  resolveThumbnailEditLearned,
  shouldPromptAdvanced,
  shouldShowReorderHint,
  shouldShowThumbnailEditHint,
  someClipsBelowTier,
  sourceExceeds4k,
  type AdvancedExportState,
} from '../src/ui/viewMode';

describe('viewMode', () => {
  const customAdv: AdvancedExportState = {
    mode: 'reencode',
    container: 'mkv',
    targetResolution: '720p',
    targetFps: '60',
    quality: 'compact',
    matchLoudness: true,
    fadeSec: 1,
    inbandHeaders: false,
    embedCaptions: false,
  };

  it('defaults first-time users to Easy (simple) on every viewport', () => {
    expect(defaultUiMode(true)).toBe('simple');
    expect(defaultUiMode(false)).toBe('simple');
    expect(resolveInitialUiMode(null, true)).toBe('simple');
    expect(resolveInitialUiMode(null, false)).toBe('simple');
  });

  it('respects stored user preference over viewport default', () => {
    expect(resolveInitialUiMode('advanced', true)).toBe('advanced');
    expect(resolveInitialUiMode('simple', false)).toBe('simple');
    expect(resolveInitialUiMode('invalid', true)).toBe('simple');
  });

  it('prompts only when leaving Easy for Advanced, until "Don\'t ask again"', () => {
    expect(shouldPromptAdvanced('simple', 'advanced', false)).toBe(true);
    expect(shouldPromptAdvanced('simple', 'advanced', true)).toBe(false);
    expect(shouldPromptAdvanced('advanced', 'simple', false)).toBe(false);
    expect(shouldPromptAdvanced('simple', 'simple', false)).toBe(false);
    expect(shouldPromptAdvanced('advanced', 'advanced', false)).toBe(false);
  });

  it('uses clean Full Auto defaults in Simple mode without altering Advanced state', () => {
    expect(resolveExportConfig('simple', customAdv)).toEqual({
      mode: 'auto',
      container: 'mp4',
      targetResolution: 'landscape-1080',
      targetFps: 'match',
      quality: 'high',
      matchLoudness: false,
      fadeSec: 0,
      inbandHeaders: true,
      embedCaptions: true,
      forceExactResolution: true,
      audioOnly: false,
      audioFormat: 'mp3',
    });
    expect(resolveExportConfig('advanced', customAdv)).toEqual({
      ...customAdv,
      audioOnly: false,
      audioFormat: 'mp3',
    });
  });

  it('threads the Video/Audio output choice into both modes', () => {
    expect(resolveOutputKind('audio')).toBe('audio');
    expect(resolveOutputKind('video')).toBe('video');
    expect(resolveOutputKind(null)).toBe('video');
    expect(resolveOutputKind('junk')).toBe('video');
    expect(resolveExportConfig('simple', customAdv, 'portrait', 'audio').audioOnly).toBe(true);
    expect(resolveExportConfig('advanced', customAdv, 'landscape', 'audio').audioOnly).toBe(true);
    expect(resolveExportConfig('simple', customAdv, 'portrait', 'video').audioOnly).toBe(false);
  });

  it('defaults audio format to MP3 and threads the choice into both modes', () => {
    expect(resolveAudioFormat(null)).toBe('mp3');
    expect(resolveAudioFormat('mp3')).toBe('mp3');
    expect(resolveAudioFormat('m4a')).toBe('m4a');
    expect(resolveAudioFormat('junk')).toBe('mp3');
    expect(
      resolveExportConfig('simple', customAdv, 'portrait', 'audio', '1080', 'm4a').audioFormat,
    ).toBe('m4a');
    expect(
      resolveExportConfig('advanced', customAdv, 'landscape', 'audio', '1080', 'm4a')
        .audioFormat,
    ).toBe('m4a');
  });

  it('guesses Portrait/Landscape from the first clip shape', () => {
    expect(guessEasyFormat(1080, 1920)).toBe('portrait');
    expect(guessEasyFormat(1920, 1080)).toBe('landscape');
    expect(guessEasyFormat(1080, 1080)).toBe('landscape');
    expect(guessEasyFormat(0, 0)).toBeNull();
  });

  it('maps Easy Portrait/Landscape to exact output sizes', () => {
    expect(resolveExportConfig('simple', customAdv, 'portrait').targetResolution).toBe('portrait-1080');
    expect(resolveExportConfig('simple', customAdv, 'landscape').targetResolution).toBe('landscape-1080');
    expect(easyFormatDimensions('portrait')).toEqual({ width: 1080, height: 1920 });
    expect(easyFormatDimensions('landscape')).toEqual({ width: 1920, height: 1080 });
    expect(resolveEasyFormat('portrait')).toBe('portrait');
    expect(resolveEasyFormat('landscape')).toBe('landscape');
    expect(resolveEasyFormat(null)).toBe('landscape');
    expect(resolveEasyFormat('junk')).toBe('landscape');
  });

  it('classifies clip resolution tiers orientation-independently', () => {
    expect(clipQualityTier(3840, 2160)).toBe('4k');
    expect(clipQualityTier(2160, 3840)).toBe('4k');
    expect(clipQualityTier(7680, 4320)).toBe('4k'); // capped
    expect(clipQualityTier(2560, 1440)).toBe('1440');
    expect(clipQualityTier(1440, 2560)).toBe('1440');
    expect(clipQualityTier(1920, 1080)).toBe('1080');
    expect(clipQualityTier(1080, 1920)).toBe('1080');
    expect(clipQualityTier(1280, 720)).toBe('1080');
    expect(clipQualityTier(null, null)).toBe('1080'); // audio file
  });

  it('takes the highest tier across the queue, ignoring audio files', () => {
    expect(highestQualityTier([{ width: 1920, height: 1080 }])).toBe('1080');
    expect(
      highestQualityTier([
        { width: 1920, height: 1080 },
        { width: null, height: null },
        { width: 1440, height: 2560 },
      ]),
    ).toBe('1440');
    expect(
      highestQualityTier([
        { width: 2560, height: 1440 },
        { width: 2160, height: 3840 },
      ]),
    ).toBe('4k');
    expect(highestQualityTier([])).toBe('1080');
  });

  it('maps format + tier to exact dimensions, targets and labels', () => {
    expect(easyQualityDimensions('landscape', '4k')).toEqual({ width: 3840, height: 2160 });
    expect(easyQualityDimensions('portrait', '4k')).toEqual({ width: 2160, height: 3840 });
    expect(easyQualityDimensions('landscape', '1440')).toEqual({ width: 2560, height: 1440 });
    expect(easyQualityDimensions('portrait', '1440')).toEqual({ width: 1440, height: 2560 });
    expect(easyQualityDimensions('landscape', '1080')).toEqual({ width: 1920, height: 1080 });
    expect(easyQualityTargetResolution('portrait', '4k')).toBe('portrait-4k');
    expect(easyQualityTargetResolution('landscape', '1440')).toBe('landscape-1440');
    expect(qualityTierLabel('4k')).toBe('4K');
    expect(qualityTierLabel('1440')).toBe('1440');
    expect(qualityTierLabel('1080')).toBe('1080');
  });

  it('defaults to 1080; original follows the highest source class', () => {
    expect(resolveEasyQualityChoice('original')).toBe('original');
    expect(resolveEasyQualityChoice('1080')).toBe('1080');
    expect(resolveEasyQualityChoice(null)).toBe('1080');
    expect(resolveEasyQualityChoice('junk')).toBe('1080');
    expect(effectiveEasyQualityTier('1080', '4k')).toBe('1080');
    expect(effectiveEasyQualityTier('original', '4k')).toBe('4k');
    expect(effectiveEasyQualityTier('original', '1440')).toBe('1440');
    expect(effectiveEasyQualityTier('original', '1080')).toBe('1080');
  });

  it('threads the quality tier into Easy config only, never Advanced', () => {
    expect(resolveExportConfig('simple', customAdv, 'portrait', 'video', '4k').targetResolution).toBe(
      'portrait-4k',
    );
    expect(
      resolveExportConfig('simple', customAdv, 'landscape', 'video', '1440').targetResolution,
    ).toBe('landscape-1440');
    // Advanced keeps its own resolution control untouched by Easy quality.
    expect(resolveExportConfig('advanced', customAdv, 'portrait', 'video', '4k')).toEqual({
      ...customAdv,
      audioOnly: false,
      audioFormat: 'mp3',
    });
  });

  it('flags enlarged clips and above-4K sources for the Preview note', () => {
    const mixed = [
      { width: 3840, height: 2160 },
      { width: 1280, height: 720 },
      { width: null, height: null },
    ];
    expect(someClipsBelowTier(mixed, '4k')).toBe(true);
    expect(someClipsBelowTier([{ width: 3840, height: 2160 }], '4k')).toBe(false);
    expect(sourceExceeds4k([{ width: 7680, height: 4320 }])).toBe(true);
    expect(sourceExceeds4k([{ width: 3840, height: 2160 }])).toBe(false);
  });

  it('teaches thumbnail editing only until the editor is opened once', () => {
    expect(resolveThumbnailEditLearned('1')).toBe(true);
    expect(resolveThumbnailEditLearned(null)).toBe(false);
    expect(resolveThumbnailEditLearned('junk')).toBe(false);
    expect(shouldShowThumbnailEditHint(false, 1)).toBe(true);
    expect(shouldShowThumbnailEditHint(false, 3)).toBe(true);
    expect(shouldShowThumbnailEditHint(false, 0)).toBe(false);
    expect(shouldShowThumbnailEditHint(true, 3)).toBe(false);
  });

  it('teaches reordering only until first reorder, sequenced after the trim hint', () => {
    expect(resolveReorderLearned('1')).toBe(true);
    expect(resolveReorderLearned(null)).toBe(false);
    expect(shouldShowReorderHint(false, 2, false)).toBe(true);
    expect(shouldShowReorderHint(false, 1, false)).toBe(false);
    expect(shouldShowReorderHint(false, 3, true)).toBe(false);
    expect(shouldShowReorderHint(true, 3, false)).toBe(false);
  });

  it('computes visual order while dragging a clip to a new slot', () => {
    expect(reorderVisualOrder(4, 0, 2)).toEqual([1, 2, 0, 3]);
    expect(reorderVisualOrder(4, 3, 1)).toEqual([0, 3, 1, 2]);
    expect(reorderVisualOrder(4, 1, 1)).toEqual([0, 1, 2, 3]);
    expect(reorderVisualOrder(4, 9, 1)).toEqual([0, 1, 2, 3]);
  });

  it('picks the nearest slot centre as the drag target', () => {
    const centers = [
      { x: 50, y: 50 },
      { x: 150, y: 50 },
      { x: 50, y: 150 },
      { x: 150, y: 150 },
    ];
    expect(reorderTargetIndex(centers, { x: 140, y: 60 }, 0)).toBe(1);
    expect(reorderTargetIndex(centers, { x: 60, y: 140 }, 0)).toBe(2);
    expect(reorderTargetIndex(centers, { x: 55, y: 55 }, 0)).toBe(0);
    expect(reorderTargetIndex([], { x: 0, y: 0 }, 2)).toBe(2);
  });
});
