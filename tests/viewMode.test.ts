import { describe, expect, it } from 'vitest';
import {
  defaultUiMode,
  resolveExportConfig,
  resolveInitialUiMode,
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

  it('defaults first-time users to Simple on mobile and Advanced on desktop', () => {
    expect(defaultUiMode(true)).toBe('simple');
    expect(defaultUiMode(false)).toBe('advanced');
    expect(resolveInitialUiMode(null, true)).toBe('simple');
    expect(resolveInitialUiMode(null, false)).toBe('advanced');
  });

  it('respects stored user preference over viewport default', () => {
    expect(resolveInitialUiMode('advanced', true)).toBe('advanced');
    expect(resolveInitialUiMode('simple', false)).toBe('simple');
    expect(resolveInitialUiMode('invalid', true)).toBe('simple');
  });

  it('uses clean Full Auto defaults in Simple mode without altering Advanced state', () => {
    expect(resolveExportConfig('simple', customAdv)).toEqual({
      mode: 'auto',
      container: 'mp4',
      targetResolution: 'auto',
      targetFps: 'match',
      quality: 'high',
      matchLoudness: false,
      fadeSec: 0,
      inbandHeaders: true,
      embedCaptions: true,
    });
    expect(resolveExportConfig('advanced', customAdv)).toBe(customAdv);
  });
});
