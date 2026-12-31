import { describe, expect, it } from 'vitest';
import {
  FALLBACK_MAX_AUDIO_BYTES,
  FALLBACK_MAX_INPUT_BYTES,
  buildAudioExtractArgs,
  buildAudioFixArgs,
  buildConvertArgs,
  canCopyVideoIntoMp4,
  chooseConvertMode,
  convertBlockedMessage,
  desktopAudioFixCommand,
  estimateExtractedAudioBytes,
  fallbackFileName,
  friendlyAudioCodecName,
  hasOpfsSupport,
  isUnsupportedFormatError,
  needsAudioFix,
  needsDecodeFix,
  planConvertPath,
  remuxShiftPlan,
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

  it('builds audio-extract args with no video stream', () => {
    const args = buildAudioExtractArgs('/in/input', 'audio.m4a', { channels: 6 });
    expect(args).toContain('0:a:0');
    expect(args).toContain('-vn');
    expect(args).not.toContain('0:v:0');
    expect(args).not.toContain('copy');
    expect(args[args.indexOf('-c:a') + 1]).toBe('aac');
    expect(args[args.indexOf('-b:a') + 1]).toBe('384k');
    expect(args).not.toContain('-ac');
    expect(args[args.length - 1]).toBe('audio.m4a');
    expect(buildAudioExtractArgs('/in/input', 'audio.m4a', { channels: 2 })).toContain('192k');
  });

  it('estimates extracted audio size from duration and channels', () => {
    // 1 hour stereo at 192 kbps ≈ 86 MB (+5% overhead).
    const stereo = estimateExtractedAudioBytes(3600, 2)!;
    expect(stereo).toBeGreaterThan(85 * 1024 * 1024);
    expect(stereo).toBeLessThan(95 * 1024 * 1024);
    expect(estimateExtractedAudioBytes(3600, 6)!).toBeCloseTo(stereo * 2, -4);
    expect(estimateExtractedAudioBytes(null, 2)).toBeNull();
    expect(estimateExtractedAudioBytes(0, 2)).toBeNull();
    expect(estimateExtractedAudioBytes(undefined, 2)).toBeNull();
  });

  it('plans the conversion path by mode, size, audio length and OPFS', () => {
    const gb = 1024 ** 3;
    const base = { durationSec: 7200, channels: 6, opfsAvailable: true };
    // At/under 2 GB everything uses the in-memory path, whatever the mode.
    expect(planConvertPath({ ...base, mode: 'audio-fix', sizeBytes: 2 * gb })).toEqual({
      path: 'memfs',
    });
    expect(planConvertPath({ ...base, mode: 'full', sizeBytes: gb })).toEqual({ path: 'memfs' });
    // Over 2 GB an audio-fix streams to disk; a full convert stays blocked.
    expect(
      planConvertPath({ ...base, mode: 'audio-fix', sizeBytes: FALLBACK_MAX_INPUT_BYTES + 1 }),
    ).toEqual({ path: 'large-audio-fix' });
    expect(planConvertPath({ ...base, mode: 'full', sizeBytes: 5 * gb })).toEqual({
      path: 'blocked',
      reason: 'full-too-large',
    });
    // No OPFS: large audio-fix cannot stream, so it is blocked with a reason.
    expect(
      planConvertPath({ ...base, mode: 'audio-fix', sizeBytes: 5 * gb, opfsAvailable: false }),
    ).toEqual({ path: 'blocked', reason: 'no-opfs' });
    // Absurdly long audio would not fit memory even extracted.
    const hugeDuration = (FALLBACK_MAX_AUDIO_BYTES * 8) / 384_000 + 3600;
    expect(
      planConvertPath({
        mode: 'audio-fix',
        sizeBytes: 5 * gb,
        durationSec: hugeDuration,
        channels: 6,
        opfsAvailable: true,
      }),
    ).toEqual({ path: 'blocked', reason: 'audio-too-large' });
    // Unknown duration does not block; the extracted size is checked after.
    expect(
      planConvertPath({
        mode: 'audio-fix',
        sizeBytes: 5 * gb,
        durationSec: null,
        channels: 6,
        opfsAvailable: true,
      }),
    ).toEqual({ path: 'large-audio-fix' });
  });

  it('detects OPFS support from the navigator shape', () => {
    expect(hasOpfsSupport({ storage: { getDirectory: () => undefined } })).toBe(true);
    expect(hasOpfsSupport({ storage: {} })).toBe(false);
    expect(hasOpfsSupport({})).toBe(false);
    expect(hasOpfsSupport(undefined)).toBe(false);
  });

  it('writes plain blocked messages with the desktop command where useful', () => {
    expect(desktopAudioFixCommand('movie.mkv', 6)).toBe(
      'ffmpeg -i "movie.mkv" -map 0:v:0 -map 0:a:0 -c:v copy -c:a aac -b:a 384k "movie-fixed.mp4"',
    );
    const noOpfs = convertBlockedMessage('movie.mkv', 'no-opfs', 6);
    expect(noOpfs).toMatch(/larger than 2 GB/);
    expect(noOpfs).toMatch(/OPFS/);
    expect(noOpfs).toContain('ffmpeg -i "movie.mkv"');
    expect(convertBlockedMessage('movie.mkv', 'audio-too-large', 2)).toContain('-b:a 192k');
    expect(convertBlockedMessage('movie.mkv', 'full-too-large')).toMatch(
      /larger than 2 GB, which the in-browser converter cannot handle/,
    );
  });

  it('preserves the A/V start offset in the remux shift plan', () => {
    // Audio starts 0.5s after video: video at 0, audio shifted by the offset.
    expect(remuxShiftPlan(1.0, 1.5)).toEqual({ videoShift: 0, audioShift: 0.5 });
    // Audio starts first: both shift so audio is at 0, sync preserved.
    expect(remuxShiftPlan(1.0, 0.25)).toEqual({ videoShift: 0.75, audioShift: 0 });
    // Aligned tracks stay at 0.
    expect(remuxShiftPlan(0, 0)).toEqual({ videoShift: 0, audioShift: 0 });
    expect(remuxShiftPlan(2.5, 2.5)).toEqual({ videoShift: 0, audioShift: 0 });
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
