import type { ClipMetadata } from '../types';

/**
 * Plain-language codec help for clips this browser cannot decode.
 *
 * The classic case is Dolby audio from a movie/TV file: the container and
 * video read fine, so probing succeeds, but WebCodecs has no E-AC-3 (ec-3)
 * or AC-3 decoder — every export path that must decode the audio then
 * fails. These helpers name the problem for users and decide when the
 * FFmpeg audio-fix conversion is needed / possible.
 */

type CodecFields = Pick<ClipMetadata, 'audioCodec' | 'audioCodecString'>;
type DecodeFields = Pick<ClipMetadata, 'hasAudio' | 'canDecodeAudio' | 'canDecodeVideo' | 'width'>;

/** Raw codec identifier as probed, preferring the parameter string (ec-3…). */
export function rawAudioCodec(clip: CodecFields): string {
  return (clip.audioCodecString ?? clip.audioCodec ?? 'unknown').trim() || 'unknown';
}

/**
 * Friendly audio codec name for user-facing copy, e.g.
 * "Dolby Digital Plus (ec-3)". Unknown codecs keep their raw identifier so
 * Advanced users and logs still see exactly what was in the file.
 */
export function friendlyAudioCodecName(
  codec: string | null | undefined,
  codecString?: string | null,
): string {
  const raw = (codecString ?? codec ?? '').trim();
  const key = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  const byKey: Record<string, string> = {
    ec3: 'Dolby Digital Plus',
    eac3: 'Dolby Digital Plus',
    ac3: 'Dolby Digital',
    ac4: 'Dolby AC-4',
    dts: 'DTS',
    dtshd: 'DTS-HD',
    dtsma: 'DTS-HD Master Audio',
    truehd: 'Dolby TrueHD',
    mlp: 'Dolby TrueHD',
    aac: 'AAC',
    mp4a402: 'AAC',
    mp4a405: 'HE-AAC',
    opus: 'Opus',
    vorbis: 'Vorbis',
    flac: 'FLAC',
    mp3: 'MP3',
    alac: 'Apple Lossless',
  };
  // Parameter strings can carry suffixes (ec-3, ac-3, mp4a.40.2, Opus…);
  // also try the codec family name mediabunny reported.
  const familyKey = (codec ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const friendly = byKey[key] ?? byKey[familyKey];
  if (!friendly) return raw || 'unknown audio';
  return raw && friendly.toLowerCase() !== raw.toLowerCase()
    ? `${friendly} (${raw})`
    : friendly;
}

/** True when the clip has audio this browser cannot decode (e.g. ec-3). */
export function needsAudioFix(clip: DecodeFields): boolean {
  return clip.hasAudio && !clip.canDecodeAudio;
}

/** True when either stream needs the FFmpeg conversion to be usable.
 * Pure audio files have no video stream, so only their audio can block. */
export function needsDecodeFix(clip: DecodeFields): boolean {
  return needsAudioFix(clip) || (Boolean(clip.width) && !clip.canDecodeVideo);
}

/**
 * True when the video stream can be copied untouched into an MP4 while only
 * the audio is converted to AAC. Conservative on purpose: H.264 and HEVC
 * are the codecs MP4 players broadly accept; anything else (VP9, AV1 in
 * some players, MPEG-2…) goes through the full H.264 convert instead.
 */
export function canCopyVideoIntoMp4(videoCodec: string | null | undefined): boolean {
  return videoCodec === 'avc' || videoCodec === 'hevc';
}

/** Short badge label for a clip that needs the audio fix, e.g. "Dolby audio". */
export function audioFixBadgeLabel(clip: CodecFields): string {
  const friendly = friendlyAudioCodecName(clip.audioCodec, clip.audioCodecString);
  return friendly.startsWith('Dolby') ? 'Dolby audio' : 'Audio fix';
}

/**
 * User-facing explanation for an undecodable-audio clip, with the way out.
 * Keeps the raw codec and file name for Advanced users and logs.
 */
export function undecodableAudioMessage(
  clip: Pick<ClipMetadata, 'name' | 'audioCodec' | 'audioCodecString'>,
): string {
  const friendly = friendlyAudioCodecName(clip.audioCodec, clip.audioCodecString);
  return (
    `This browser can't decode the ${friendly} audio in ${clip.name}. ` +
    `Convert just the audio to AAC (the video stays untouched) to edit, preview and export it — ` +
    `or join it losslessly with matching clips, which copies the audio as-is.`
  );
}

/** User-facing explanation for an undecodable-video clip, with the way out. */
export function undecodableVideoMessage(
  clip: Pick<ClipMetadata, 'name' | 'videoCodec' | 'videoCodecString'>,
): string {
  const raw = clip.videoCodecString ?? clip.videoCodec ?? 'unknown';
  return (
    `This browser can't decode the video (${raw}) in ${clip.name}. ` +
    `Convert it to H.264 on this device to edit and export it, ` +
    `or join it losslessly with matching clips, which copies the video as-is.`
  );
}
