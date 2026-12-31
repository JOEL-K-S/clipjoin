import { describe, expect, it } from 'vitest';
import {
  defaultUiMode,
  easyFormatDimensions,
  guessEasyFormat,
  resolveEasyFormat,
  resolveExportConfig,
  resolveInitialUiMode,
  resolveOutputKind,
  shouldPromptAdvanced,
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
    });
    expect(resolveExportConfig('advanced', customAdv)).toEqual({ ...customAdv, audioOnly: false });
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
});
