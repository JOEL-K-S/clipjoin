import { UNSUPPORTED_FORMAT_PREFIX } from '../probe';
import { isAbortError } from './common';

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

export interface FallbackOptions {
  signal?: AbortSignal;
  /** 0..1, or null while the core is downloading or the length is unknown. */
  onProgress?: (ratio: number | null, stage: string) => void;
}

/**
 * Convert a file the browser cannot read or decode into an MP4 with FFmpeg.wasm.
 * The library and its ~31 MB core are fetched only when this runs, and are
 * cached by the service worker for offline use afterwards.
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

  try {
    await ffmpeg.load({ coreURL, wasmURL });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    ffmpeg.on('progress', ({ progress }) => {
      const ratio = Number.isFinite(progress) && progress >= 0 ? Math.min(1, progress) : null;
      onProgress?.(ratio, 'Converting…');
    });

    // WORKERFS reads the file lazily, so the source is not copied into WASM memory.
    await ffmpeg.mount('WORKERFS' as never, { blobs: [{ name: 'input', data: file }] }, '/in');
    onProgress?.(null, 'Converting…');
    const code = await ffmpeg.exec(buildConvertArgs('/in/input', 'output.mp4'));
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (code !== 0) throw new Error(`The converter could not process ${file.name}.`);

    const data = await ffmpeg.readFile('output.mp4');
    if (typeof data === 'string' || data.byteLength === 0) {
      throw new Error(`The converter produced no output for ${file.name}.`);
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
