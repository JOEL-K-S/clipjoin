import { describe, expect, it } from 'vitest';
import {
  audioOnlyBitrate,
  audioOnlyChannels,
  audioOnlyExtension,
  audioOnlyMimeType,
  audioOnlySampleRate,
  estimateAudioOnlyBytes,
  hasAnyAudio,
  isAudioFileName,
  withAudioExtension,
} from '../src/engine/audioOnly';
import { makeClip } from './helpers';

describe('audioOnly helpers', () => {
  it('detects whether any clip carries sound', () => {
    expect(hasAnyAudio([])).toBe(false);
    expect(hasAnyAudio([makeClip({ hasAudio: false })])).toBe(false);
    expect(hasAnyAudio([makeClip({ hasAudio: false }), makeClip()])).toBe(true);
  });

  it('keeps the widest channel layout, capped at 5.1', () => {
    expect(audioOnlyChannels([makeClip({ channels: 1 }), makeClip({ channels: 2 })])).toBe(2);
    expect(audioOnlyChannels([makeClip({ channels: 6 })])).toBe(6);
    expect(audioOnlyChannels([makeClip({ channels: 8 })])).toBe(6);
    expect(audioOnlyChannels([makeClip({ hasAudio: false, channels: 0 })])).toBe(2);
  });

  it('uses the widest clip sample rate', () => {
    expect(
      audioOnlySampleRate([
        makeClip({ channels: 2, sampleRate: 44100 }),
        makeClip({ channels: 6, sampleRate: 48000 }),
      ]),
    ).toBe(48000);
    expect(audioOnlySampleRate([makeClip({ hasAudio: false })])).toBe(48000);
  });

  it('scales bitrate with channels', () => {
    expect(audioOnlyBitrate(1)).toBe(96_000);
    expect(audioOnlyBitrate(2)).toBe(192_000);
    expect(audioOnlyBitrate(6)).toBe(384_000);
  });

  it('maps codec to extension and mime type', () => {
    expect(audioOnlyExtension('aac')).toBe('m4a');
    expect(audioOnlyMimeType('aac')).toBe('audio/mp4');
    expect(audioOnlyExtension('opus')).toBe('ogg');
    expect(audioOnlyMimeType('opus')).toBe('audio/ogg');
  });

  it('renames outputs to the audio extension', () => {
    expect(withAudioExtension('my-video.mp4', 'm4a')).toBe('my-video.m4a');
    expect(withAudioExtension('my-video.mkv', 'ogg')).toBe('my-video.ogg');
    expect(withAudioExtension('my-video', 'm4a')).toBe('my-video.m4a');
    expect(withAudioExtension('a.b.c.mp4', 'm4a')).toBe('a.b.c.m4a');
  });

  it('estimates a much smaller file than video', () => {
    const bytes = estimateAudioOnlyBytes(60, 2);
    expect(bytes).toBeGreaterThan(1_400_000);
    expect(bytes).toBeLessThan(1_500_000);
    expect(estimateAudioOnlyBytes(0, 2)).toBe(0);
  });

  it('recognizes pure audio files by name and type', () => {
    expect(isAudioFileName('song.mp3')).toBe(true);
    expect(isAudioFileName('voice.M4A')).toBe(true);
    expect(isAudioFileName('take.wav')).toBe(true);
    expect(isAudioFileName('clip.ogg')).toBe(true);
    expect(isAudioFileName('clip.opus')).toBe(true);
    expect(isAudioFileName('clip.flac')).toBe(true);
    expect(isAudioFileName('clip.mp4')).toBe(false);
    expect(isAudioFileName('clip.mov')).toBe(false);
    expect(isAudioFileName('noext', 'audio/mpeg')).toBe(true);
    expect(isAudioFileName('noext', 'video/mp4')).toBe(false);
  });
});
