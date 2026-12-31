import { UNSUPPORTED_FORMAT_PREFIX } from '../probe';
import { canCopyVideoIntoMp4 } from './codecHelp';
import { isAbortError } from './common';

export {
  audioFixBadgeLabel,
  canCopyVideoIntoMp4,
  friendlyAudioCodecName,
  needsAudioFix,
  needsDecodeFix,
  undecodableAudioMessage,
  undecodableVideoMessage,
} from './codecHelp';

/** FFmpeg.wasm is 32-bit: its in-memory output cannot grow past ~2 GB. */
export const FALLBACK_MAX_INPUT_BYTES = 2 * 1024 ** 3;

/** Approximate one-time download for the FFmpeg core, shown before the user agrees. */
export const FALLBACK_DOWNLOAD_MB = 31;

export function isUnsupportedFormatError(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith(UNSUPPORTED_FORMAT_PREFIX);
}

export function fallbackFileName(name: string): string {
  const stem = name.replace(/\.[^.]+$/, '') || 'video';
  return `${stem} (converted).mp4`;
}

/** H.264 + AAC in MP4: decodable everywhere, and eligible for lossless joining afterwards. */
export function buildConvertArgs(inputPath: string, outputPath: string): string[] {
  return [
    '-i', inputPath,
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '20',
    '-pix_fmt', 'yuv420p',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-sn',
    '-dn',
    '-movflags', '+faststart',
    '-y',
    outputPath,
  ];
}

export interface AudioFixArgsOptions {
  /** Probed video codec ('avc', 'hevc', …); HEVC gets the hvc1 tag for Apple players. */
  videoCodec?: string | null;
  /** Source channel count, when known. Channels are preserved either way. */
  channels?: number | null;
}

/**
 * Audio-only fix for clips whose video is fine but whose audio the browser
 * cannot decode (Dolby ec-3/ac-3 and friends): the video packets are copied
 * untouched into an MP4 and only the audio becomes AAC. Channel count and
 * sample rate are preserved (5.1 stays 5.1); surround gets a higher bitrate
 * than stereo so it is not squeezed into a stereo-sized budget.
 */
export function buildAudioFixArgs(
  inputPath: string,
  outputPath: string,
  opts: AudioFixArgsOptions = {},
): string[] {
  const channels = opts.channels ?? 2;
  const bitrate = channels > 2 ? '384k' : '192k';
  return [
    '-i', inputPath,
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-c:v', 'copy',
    ...(opts.videoCodec === 'hevc' ? ['-tag:v', 'hvc1'] : []),
    '-c:a', 'aac',
    '-b:a', bitrate,
    '-sn',
    '-dn',
    '-movflags', '+faststart',
    '-y',
    outputPath,
  ];
}

/**
 * Which conversion a clip needs:
 * - 'audio-fix': video copied untouched, audio converted to AAC (fast,
 *   no video quality loss) — only when the video is MP4-safe to copy.
 * - 'full': everything re-encoded to H.264 + AAC.
 */
export type FfmpegConvertMode = 'full' | 'audio-fix';

export function chooseConvertMode(clip: {
  hasAudio: boolean;
  canDecodeAudio: boolean;
  canDecodeVideo: boolean;
  videoCodec?: string | null;
}): FfmpegConvertMode {
  const audioOnlyProblem = clip.hasAudio && !clip.canDecodeAudio && clip.canDecodeVideo;
  return audioOnlyProblem && canCopyVideoIntoMp4(clip.videoCodec) ? 'audio-fix' : 'full';
}

export interface FallbackOptions {
  signal?: AbortSignal;
  /** 0..1, or null while the core is downloading or the length is unknown. */
  onProgress?: (ratio: number | null, stage: string) => void;
  /** Conversion to run. Defaults to the full H.264 convert. */
  mode?: FfmpegConvertMode;
  /** Probed video codec, for the audio-fix HEVC tag. */
  videoCodec?: string | null;
  /** Source audio channel count, for the audio-fix bitrate. */
  channels?: number | null;
  /**
   * Called with the mode that actually produced the output. An audio-fix
   * whose stream-copy fails retries as a full convert and reports 'full'
   * with retried=true.
   */
  onModeUsed?: (mode: FfmpegConvertMode, retried: boolean) => void;
}

/**
 * Convert a file the browser cannot read or decode into an MP4 with FFmpeg.wasm.
 * The library and its ~31 MB core are fetched only when this runs, and are
 * cached by the service worker for offline use afterwards.
 *
 * In 'audio-fix' mode the video is stream-copied and only the audio becomes
 * AAC; if that fails for any reason other than cancellation, the full
 * H.264 convert is retried automatically in the same FFmpeg instance.
 */
export async function convertWithFfmpeg(file: File, opts: FallbackOptions = {}): Promise<File> {
  const { signal, onProgress } = opts;
  if (file.size > FALLBACK_MAX_INPUT_BYTES) {
    throw new Error(
      `${file.name} is larger than 2 GB, which the in-browser converter cannot handle. Convert it with a desktop tool first.`,
    );
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  onProgress?.(null, 'Loading converter…');
  const [{ FFmpeg }, coreURL, wasmURL] = await Promise.all([
    import('@ffmpeg/ffmpeg'),
    import('@ffmpeg/core?url').then((m) => m.default),
    import('@ffmpeg/core/wasm?url').then((m) => m.default),
  ]);

  const ffmpeg = new FFmpeg();
  const onAbort = () => ffmpeg.terminate();
  signal?.addEventListener('abort', onAbort, { once: true });

  // The progress stage names the current attempt, so a retry reads honestly.
  let stage = opts.mode === 'audio-fix' ? 'Converting audio…' : 'Converting…';

  try {
    await ffmpeg.load({ coreURL, wasmURL });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    ffmpeg.on('progress', ({ progress }) => {
      const ratio = Number.isFinite(progress) && progress >= 0 ? Math.min(1, progress) : null;
      onProgress?.(ratio, stage);
    });

    // WORKERFS reads the file lazily, so the source is not copied into WASM memory.
    await ffmpeg.mount('WORKERFS' as never, { blobs: [{ name: 'input', data: file }] }, '/in');

    const runAttempt = async (mode: FfmpegConvertMode): Promise<Uint8Array> => {
      stage = mode === 'audio-fix' ? 'Converting audio…' : 'Converting…';
      onProgress?.(null, stage);
      const args =
        mode === 'audio-fix'
          ? buildAudioFixArgs('/in/input', 'output.mp4', {
              videoCodec: opts.videoCodec,
              channels: opts.channels,
            })
          : buildConvertArgs('/in/input', 'output.mp4');
      const code = await ffmpeg.exec(args);
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (code !== 0) throw new Error(`The converter could not process ${file.name}.`);
      const data = await ffmpeg.readFile('output.mp4');
      if (typeof data === 'string' || data.byteLength === 0) {
        throw new Error(`The converter produced no output for ${file.name}.`);
      }
      return data as Uint8Array;
    };

    let data: Uint8Array;
    if (opts.mode === 'audio-fix') {
      try {
        data = await runAttempt('audio-fix');
        opts.onModeUsed?.('audio-fix', false);
      } catch (err) {
        // Cancellation is final; anything else (exotic video stream that
        // refuses to copy into MP4, odd audio layout…) falls back to the
        // full convert rather than failing the user.
        if (signal?.aborted || isAbortError(err)) throw err;
        stage = 'Converting video too…';
        onProgress?.(null, stage);
        data = await runAttempt('full');
        opts.onModeUsed?.('full', true);
      }
    } else {
      data = await runAttempt('full');
      opts.onModeUsed?.('full', false);
    }

    return new File([data as BlobPart], fallbackFileName(file.name), {
      type: 'video/mp4',
      lastModified: Date.now(),
    });
  } catch (err) {
    // terminate() rejects pending calls with a generic error; report it as a cancel.
    if (signal?.aborted && !isAbortError(err)) throw new DOMException('Aborted', 'AbortError');
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    ffmpeg.terminate();
  }
}
