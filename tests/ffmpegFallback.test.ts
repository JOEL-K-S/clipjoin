import { describe, expect, it } from 'vitest';
import {
  buildConvertArgs,
  fallbackFileName,
  isUnsupportedFormatError,
} from '../src/engine/ffmpegFallback';

describe('ffmpeg fallback helpers', () => {
  it('detects only unsupported-format probe errors', () => {
    expect(isUnsupportedFormatError(new Error('Unsupported or unreadable media format: a.avi'))).toBe(true);
    expect(isUnsupportedFormatError(new Error('No video track found in a.mp4'))).toBe(false);
    expect(isUnsupportedFormatError('nope')).toBe(false);
  });

  it('names converted files as mp4', () => {
    expect(fallbackFileName('clip.final.avi')).toBe('clip.final (converted).mp4');
    expect(fallbackFileName('.avi')).toBe('video (converted).mp4');
  });

  it('builds H.264/AAC args with optional audio', () => {
    const args = buildConvertArgs('/in/input', 'output.mp4');
    expect(args).toContain('0:a:0?');
    expect(args[args.length - 1]).toBe('output.mp4');
  });
});
