import { describe, expect, it } from 'vitest';
import {
  buildAudioFixArgs,
  buildConvertArgs,
  canCopyVideoIntoMp4,
  chooseConvertMode,
  fallbackFileName,
  friendlyAudioCodecName,
  isUnsupportedFormatError,
  needsAudioFix,
  needsDecodeFix,
  undecodableAudioMessage,
} from '../src/engine/ffmpegFallback';
import { makeClip } from './helpers';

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

  it('builds audio-fix args that copy video and convert only audio to AAC', () => {
    const args = buildAudioFixArgs('/in/input', 'output.mp4', {
      videoCodec: 'avc',
      channels: 2,
    });
    expect(args).toContain('0:a:0?');
    expect(args[args.indexOf('-c:v') + 1]).toBe('copy');
    expect(args[args.indexOf('-c:a') + 1]).toBe('aac');
    expect(args[args.indexOf('-b:a') + 1]).toBe('192k');
    expect(args).not.toContain('libx264');
    expect(args).not.toContain('-tag:v');
    expect(args[args.length - 1]).toBe('output.mp4');
  });

  it('tags copied HEVC as hvc1 and gives surround audio a higher bitrate', () => {
    const args = buildAudioFixArgs('/in/input', 'output.mp4', {
      videoCodec: 'hevc',
      channels: 6,
    });
    expect(args[args.indexOf('-tag:v') + 1]).toBe('hvc1');
    expect(args[args.indexOf('-b:a') + 1]).toBe('384k');
    // No -ac downmix: the channel layout is preserved.
    expect(args).not.toContain('-ac');
  });

  it('only stream-copies MP4-safe video codecs', () => {
    expect(canCopyVideoIntoMp4('avc')).toBe(true);
    expect(canCopyVideoIntoMp4('hevc')).toBe(true);
    expect(canCopyVideoIntoMp4('vp9')).toBe(false);
    expect(canCopyVideoIntoMp4('av1')).toBe(false);
    expect(canCopyVideoIntoMp4(null)).toBe(false);
    expect(canCopyVideoIntoMp4(undefined)).toBe(false);
  });

  it('chooses audio-fix only for an audio-only problem with copyable video', () => {
    const dolby = { hasAudio: true, canDecodeAudio: false, canDecodeVideo: true };
    expect(chooseConvertMode({ ...dolby, videoCodec: 'avc' })).toBe('audio-fix');
    expect(chooseConvertMode({ ...dolby, videoCodec: 'hevc' })).toBe('audio-fix');
    expect(chooseConvertMode({ ...dolby, videoCodec: 'vp9' })).toBe('full');
    expect(chooseConvertMode({ ...dolby, canDecodeVideo: false, videoCodec: 'avc' })).toBe('full');
    expect(
      chooseConvertMode({ hasAudio: true, canDecodeAudio: true, canDecodeVideo: true, videoCodec: 'avc' }),
    ).toBe('full');
  });

  it('detects clips needing the audio/decode fix', () => {
    expect(needsAudioFix(makeClip({ canDecodeAudio: false }))).toBe(true);
    expect(needsAudioFix(makeClip({ hasAudio: false, canDecodeAudio: false }))).toBe(false);
    expect(needsAudioFix(makeClip())).toBe(false);
    expect(needsDecodeFix(makeClip({ canDecodeVideo: false }))).toBe(true);
    expect(needsDecodeFix(makeClip())).toBe(false);
  });

  it('names Dolby codecs in plain language, keeping the raw identifier', () => {
    expect(friendlyAudioCodecName(null, 'ec-3')).toBe('Dolby Digital Plus (ec-3)');
    expect(friendlyAudioCodecName(null, 'ac-3')).toBe('Dolby Digital (ac-3)');
    expect(friendlyAudioCodecName(null, 'eac3')).toBe('Dolby Digital Plus (eac3)');
    expect(friendlyAudioCodecName('aac', 'mp4a.40.2')).toBe('AAC (mp4a.40.2)');
    expect(friendlyAudioCodecName(null, 'xyz-9')).toBe('xyz-9');
    expect(friendlyAudioCodecName(null, null)).toBe('unknown audio');
  });

  it('explains undecodable audio with the way out, not a raw codec error', () => {
    const msg = undecodableAudioMessage(
      makeClip({ name: 'movie.mkv', audioCodec: null, audioCodecString: 'ec-3' }),
    );
    expect(msg).toMatch(/Dolby Digital Plus \(ec-3\)/);
    expect(msg).toMatch(/movie\.mkv/);
    expect(msg).toMatch(/Convert just the audio to AAC/);
    expect(msg).toMatch(/losslessly/);
    expect(msg).not.toMatch(/Browser cannot decode audio codec/);
  });
});
