import { UNSUPPORTED_FORMAT_PREFIX } from '../probe';
import { canCopyVideoIntoMp4 } from './codecHelp';
import { isAbortError } from './common';
import { GopTimestampGuard, storageQuotaDecision } from './exportErrors';

export {
  audioFixBadgeLabel,
  canCopyVideoIntoMp4,
  friendlyAudioCodecName,
  needsAudioFix,
  needsDecodeFix,
  undecodableAudioMessage,
  undecodableVideoMessage,
} from './codecHelp';

/**
 * FFmpeg.wasm is 32-bit: output written to its in-memory filesystem (MEMFS)
 * cannot grow past ~2 GB. Input is mounted lazily via WORKERFS, so this cap
 * is really about the converted output. Conversions whose output is small
 * (audio-fix on a large file: extract AAC only, then stream-remux the
 * untouched video packets to disk) are exempt — see planConvertPath.
 */
export const FALLBACK_MAX_INPUT_BYTES = 2 * 1024 ** 3;

/**
 * Cap for the extracted AAC track in the large-file audio-fix path. It lives
 * in MEMFS and is then copied out to JS, so keep a wide margin under the
 * ~2 GB ceiling. At 384 kbps surround this is still ~5.8 hours of audio.
 */
export const FALLBACK_MAX_AUDIO_BYTES = 1024 ** 3;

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

/** AAC bitrate for the audio fix: surround gets more than a stereo budget. */
export function audioFixBitrateKbps(channels?: number | null): number {
  return (channels ?? 2) > 2 ? 384 : 192;
}

/** Rough size of the extracted AAC track, for the MEMFS guard. */
export function estimateExtractedAudioBytes(
  durationSec: number | null | undefined,
  channels?: number | null,
): number | null {
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) return null;
  // 5% container/priming overhead on top of the raw bitrate math.
  return Math.ceil(((durationSec * audioFixBitrateKbps(channels) * 1000) / 8) * 1.05);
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
  const bitrate = `${audioFixBitrateKbps(opts.channels)}k`;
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
 * Large-file audio-fix, stage 1: extract ONLY the audio as AAC (.m4a).
 * The output is a few hundred MB at most, so it fits MEMFS even when the
 * source video is many GB. Channels/sample rate preserved; the original
 * A/V start offset is re-applied during the remux stage, so no timestamp
 * copying is wanted here.
 */
export function buildAudioExtractArgs(
  inputPath: string,
  outputPath: string,
  opts: AudioFixArgsOptions = {},
): string[] {
  return [
    '-i', inputPath,
    '-map', '0:a:0',
    '-vn',
    '-c:a', 'aac',
    '-b:a', `${audioFixBitrateKbps(opts.channels)}k`,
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

/**
 * How a conversion will run:
 * - 'memfs': today's path — FFmpeg writes the whole converted MP4 in memory.
 * - 'large-audio-fix': extract AAC only, then stream-remux untouched video
 *   packets + AAC to an OPFS file on disk. No multi-GB RAM, no size cap.
 * - 'blocked': cannot run in this browser; `reason` says why, in plain words
 *   via convertBlockedMessage.
 */
export type ConvertPath = 'memfs' | 'large-audio-fix' | 'blocked';
export type ConvertBlockReason = 'full-too-large' | 'audio-too-large' | 'no-opfs';

export interface ConvertPlan {
  path: ConvertPath;
  reason?: ConvertBlockReason;
}

export function planConvertPath(input: {
  mode: FfmpegConvertMode;
  sizeBytes: number;
  durationSec?: number | null;
  channels?: number | null;
  opfsAvailable: boolean;
}): ConvertPlan {
  if (input.sizeBytes <= FALLBACK_MAX_INPUT_BYTES) return { path: 'memfs' };
  // A full re-encode writes the whole video through MEMFS; that stays capped.
  if (input.mode !== 'audio-fix') return { path: 'blocked', reason: 'full-too-large' };
  const audioBytes = estimateExtractedAudioBytes(input.durationSec, input.channels);
  if (audioBytes !== null && audioBytes > FALLBACK_MAX_AUDIO_BYTES) {
    return { path: 'blocked', reason: 'audio-too-large' };
  }
  if (!input.opfsAvailable) return { path: 'blocked', reason: 'no-opfs' };
  return { path: 'large-audio-fix' };
}

/** Desktop equivalent of the audio fix, for browsers that cannot stream to disk. */
export function desktopAudioFixCommand(name: string, channels?: number | null): string {
  const stem = name.replace(/\.[^.]+$/, '') || 'video';
  return (
    `ffmpeg -i "${name}" -map 0:v:0 -map 0:a:0 -c:v copy -c:a aac ` +
    `-b:a ${audioFixBitrateKbps(channels)}k "${stem}-fixed.mp4"`
  );
}

export function convertBlockedMessage(
  name: string,
  reason: ConvertBlockReason,
  channels?: number | null,
): string {
  switch (reason) {
    case 'audio-too-large':
      return (
        `${name} is so long that even its converted audio would be too large ` +
        `for the in-browser converter. Convert its audio to AAC with a desktop tool first: ` +
        desktopAudioFixCommand(name, channels)
      );
    case 'no-opfs':
      return (
        `${name} is larger than 2 GB. Fixing its audio in the browser needs to ` +
        `stream the rebuilt video to disk (OPFS), which this browser does not support. ` +
        `Try Chrome/Edge, or convert its audio to AAC with a desktop tool first: ` +
        desktopAudioFixCommand(name, channels)
      );
    case 'full-too-large':
      return (
        `${name} is larger than 2 GB, which the in-browser converter cannot handle. ` +
        `Convert it with a desktop tool first.`
      );
  }
}

/** True when OPFS streaming writes are available (Chrome/Edge, Safari 15.2+…). */
export function hasOpfsSupport(
  nav: { storage?: { getDirectory?: unknown } } | undefined = typeof navigator !== 'undefined'
    ? navigator
    : undefined,
): boolean {
  return typeof nav?.storage?.getDirectory === 'function';
}

/**
 * A/V sync for the remux: video packets are rebased to the first video
 * timestamp, extracted-audio packets to their own first timestamp, then the
 * original audio-vs-video start offset is re-applied. If audio started
 * before video, both tracks shift so the earliest starts at 0 (MP4
 * timestamps cannot go negative) and relative sync is preserved.
 */
export function remuxShiftPlan(
  videoFirstTs: number,
  audioFirstTs: number,
): { videoShift: number; audioShift: number } {
  const offset = audioFirstTs - videoFirstTs;
  const base = Math.min(0, offset);
  return { videoShift: base === 0 ? 0 : -base, audioShift: offset - base };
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
  /** Source duration, for the extracted-audio size guard on large files. */
  durationSec?: number | null;
  /** Source frame rate, carried into the remuxed file on the large-file path. */
  fps?: number | null;
  /**
   * Called with the OPFS temp-file name when the large-file path produced
   * the result on disk. The caller owns its lifecycle from there (delete via
   * deleteOpfsConversion when the clip leaves the project).
   */
  onTempFile?: (name: string) => void;
  /**
   * Called with the mode that actually produced the output. An audio-fix
   * whose stream-copy fails retries as a full convert and reports 'full'
   * with retried=true.
   */
  onModeUsed?: (mode: FfmpegConvertMode, retried: boolean) => void;
}

type FfmpegInstance = InstanceType<typeof import('@ffmpeg/ffmpeg').FFmpeg>;

/**
 * Load FFmpeg.wasm (core fetched on first use, service-worker cached after),
 * mount the source lazily via WORKERFS so it is never copied into WASM
 * memory, and run `fn`. `setStage` names the current attempt for progress;
 * `scaleProgress` maps FFmpeg's 0..1 onto a slice of overall progress.
 */
async function withFfmpeg<T>(
  file: File,
  opts: FallbackOptions,
  initialStage: string,
  scaleProgress: (ratio: number) => number,
  fn: (
    ffmpeg: FfmpegInstance,
    setStage: (stage: string) => void,
    run: (args: string[], outputName: string) => Promise<Uint8Array>,
  ) => Promise<T>,
): Promise<T> {
  const { signal, onProgress } = opts;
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
  let stage = initialStage;

  try {
    await ffmpeg.load({ coreURL, wasmURL });
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    ffmpeg.on('progress', ({ progress }) => {
      const ratio =
        Number.isFinite(progress) && progress >= 0 ? Math.min(1, progress) : null;
      onProgress?.(ratio === null ? null : scaleProgress(ratio), stage);
    });

    // WORKERFS reads the file lazily, so the source is not copied into WASM memory.
    await ffmpeg.mount('WORKERFS' as never, { blobs: [{ name: 'input', data: file }] }, '/in');

    const run = async (args: string[], outputName: string): Promise<Uint8Array> => {
      const code = await ffmpeg.exec(args);
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (code !== 0) throw new Error(`The converter could not process ${file.name}.`);
      const data = await ffmpeg.readFile(outputName);
      if (typeof data === 'string' || data.byteLength === 0) {
        throw new Error(`The converter produced no output for ${file.name}.`);
      }
      return data as Uint8Array;
    };

    return await fn(ffmpeg, (s) => {
      stage = s;
      onProgress?.(null, stage);
    }, run);
  } catch (err) {
    // terminate() rejects pending calls with a generic error; report it as a cancel.
    if (signal?.aborted && !isAbortError(err)) throw new DOMException('Aborted', 'AbortError');
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    ffmpeg.terminate();
  }
}

/**
 * Convert a file the browser cannot read or decode into an MP4 with FFmpeg.wasm.
 * The library and its ~31 MB core are fetched only when this runs, and are
 * cached by the service worker for offline use afterwards.
 *
 * In 'audio-fix' mode the video is stream-copied and only the audio becomes
 * AAC; if that fails for any reason other than cancellation, the full
 * H.264 convert is retried automatically in the same FFmpeg instance.
 *
 * Files over 2 GB: a full convert still cannot run (its output would live
 * in MEMFS), but an audio-fix can — the AAC track is extracted on its own
 * and the untouched video packets are stream-remuxed with it to an OPFS
 * file on disk, so nothing multi-GB ever sits in RAM.
 */
export async function convertWithFfmpeg(file: File, opts: FallbackOptions = {}): Promise<File> {
  const mode = opts.mode ?? 'full';
  const plan = planConvertPath({
    mode,
    sizeBytes: file.size,
    durationSec: opts.durationSec,
    channels: opts.channels,
    opfsAvailable: hasOpfsSupport(),
  });
  if (plan.path === 'blocked') {
    throw new Error(convertBlockedMessage(file.name, plan.reason!, opts.channels));
  }
  if (plan.path === 'large-audio-fix') {
    return convertLargeAudioFix(file, opts);
  }

  const data = await withFfmpeg(
    file,
    opts,
    mode === 'audio-fix' ? 'Converting audio…' : 'Converting…',
    (ratio) => ratio,
    async (_ffmpeg, setStage, run) => {
      const runAttempt = (attempt: FfmpegConvertMode): Promise<Uint8Array> => {
        setStage(attempt === 'audio-fix' ? 'Converting audio…' : 'Converting…');
        const args =
          attempt === 'audio-fix'
            ? buildAudioFixArgs('/in/input', 'output.mp4', {
                videoCodec: opts.videoCodec,
                channels: opts.channels,
              })
            : buildConvertArgs('/in/input', 'output.mp4');
        return run(args, 'output.mp4');
      };

      if (mode === 'audio-fix') {
        try {
          const out = await runAttempt('audio-fix');
          opts.onModeUsed?.('audio-fix', false);
          return out;
        } catch (err) {
          // Cancellation is final; anything else (exotic video stream that
          // refuses to copy into MP4, odd audio layout…) falls back to the
          // full convert rather than failing the user.
          if (opts.signal?.aborted || isAbortError(err)) throw err;
          setStage('Converting video too…');
          const out = await runAttempt('full');
          opts.onModeUsed?.('full', true);
          return out;
        }
      }
      const out = await runAttempt('full');
      opts.onModeUsed?.('full', false);
      return out;
    },
  );

  return new File([data as BlobPart], fallbackFileName(file.name), {
    type: 'video/mp4',
    lastModified: Date.now(),
  });
}

/* ---- Large-file audio-fix: extract AAC, stream-remux to OPFS ---- */

const OPFS_TEMP_PREFIX = 'clipjoin-converted-';

function opfsTempName(): string {
  return `${OPFS_TEMP_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 10)}.mp4`;
}

/** Delete an OPFS conversion temp file. Best-effort; never throws. */
export async function deleteOpfsConversion(name: string | undefined | null): Promise<void> {
  if (!name || !name.startsWith(OPFS_TEMP_PREFIX) || !hasOpfsSupport()) return;
  try {
    const dir = await navigator.storage.getDirectory();
    await dir.removeEntry(name);
  } catch {
    // Already gone, or still locked by an open stream — the stale sweep retries.
  }
}

/**
 * Remove conversion temp files left behind by earlier sessions (a converted
 * clip is not restored on resume — the original is located and converted
 * again — so anything old is orphaned). Age-gated so another tab's live
 * project is never touched.
 */
export async function sweepStaleOpfsConversions(maxAgeMs = 24 * 60 * 60 * 1000): Promise<void> {
  if (!hasOpfsSupport()) return;
  try {
    const dir = await navigator.storage.getDirectory();
    const cutoff = Date.now() - maxAgeMs;
    const entries = dir as unknown as AsyncIterable<[string, FileSystemHandle]>;
    for await (const [, handle] of entries) {
      if (handle.kind !== 'file' || !handle.name.startsWith(OPFS_TEMP_PREFIX)) continue;
      const stamp = Number(handle.name.slice(OPFS_TEMP_PREFIX.length).split('-')[0]);
      if (Number.isFinite(stamp) && stamp < cutoff) {
        await dir.removeEntry(handle.name).catch(() => undefined);
      }
    }
  } catch {
    // OPFS unavailable or iteration unsupported — cleanup is best-effort.
  }
}

async function convertLargeAudioFix(file: File, opts: FallbackOptions): Promise<File> {
  const { signal, onProgress } = opts;
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const {
    ALL_FORMATS,
    BlobSource,
    EncodedAudioPacketSource,
    EncodedPacketSink,
    EncodedVideoPacketSource,
    Input,
    Mp4OutputFormat,
    Output,
    StreamTarget,
  } = await import('mediabunny');

  // Probe the original first: remux needs its tracks/timestamps, and the
  // duration feeds the extracted-audio size guard before any download.
  const probe = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  let videoCodec: string | null;
  let videoDecoderConfig: VideoDecoderConfig | null;
  let rotation: number;
  let flip: boolean;
  let videoFirstTs: number;
  let audioFirstTs: number;
  let durationSec: number;
  try {
    const vTrack = await probe.getPrimaryVideoTrack();
    const aTrack = await probe.getPrimaryAudioTrack();
    if (!vTrack || !aTrack) {
      throw new Error(
        `${file.name} does not have the video+audio tracks the large-file audio fix needs. ` +
          `Convert its audio to AAC with a desktop tool first: ` +
          desktopAudioFixCommand(file.name, opts.channels),
      );
    }
    videoCodec = await vTrack.getCodec();
    if (!canCopyVideoIntoMp4(videoCodec)) {
      throw new Error(
        `The video in ${file.name} cannot be copied into an MP4 untouched, and a full ` +
          `re-encode of a file this large cannot run in the browser. Convert it with a desktop tool first.`,
      );
    }
    videoDecoderConfig = await vTrack.getDecoderConfig();
    rotation = await vTrack.getRotation();
    flip = await vTrack.getFlip();
    videoFirstTs = await vTrack.getFirstTimestamp();
    audioFirstTs = await aTrack.getFirstTimestamp();
    durationSec =
      opts.durationSec && opts.durationSec > 0
        ? opts.durationSec
        : ((await probe.getDurationFromMetadata()) ?? (await probe.computeDuration()));
  } finally {
    probe.dispose();
  }

  const audioBytes = estimateExtractedAudioBytes(durationSec, opts.channels);
  if (audioBytes !== null && audioBytes > FALLBACK_MAX_AUDIO_BYTES) {
    throw new Error(convertBlockedMessage(file.name, 'audio-too-large', opts.channels));
  }

  // Fail before the long extraction if the rebuilt file cannot fit on disk.
  try {
    const { quota, usage } = await navigator.storage.estimate();
    const decision = storageQuotaDecision({
      estimatedBytes: file.size,
      quota,
      usage,
      target: 'browser-storage',
    });
    if (!decision.ok) {
      throw new Error(
        `Not enough free browser storage to rebuild ${file.name} on this device. ` +
          `Free up space, or convert its audio to AAC with a desktop tool first: ` +
          desktopAudioFixCommand(file.name, opts.channels),
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Not enough free')) throw err;
    // estimate() unsupported — proceed; the write itself will surface quota errors.
  }

  void sweepStaleOpfsConversions();

  // Stage 1: extract AAC only (small; fits MEMFS). Overall progress 0–40%.
  const audioData = await withFfmpeg(
    file,
    opts,
    'Converting audio…',
    (ratio) => ratio * 0.4,
    async (_ffmpeg, setStage, run) => {
      setStage('Converting audio…');
      return run(
        buildAudioExtractArgs('/in/input', 'audio.m4a', { channels: opts.channels }),
        'audio.m4a',
      );
    },
  );
  if (audioData.byteLength > FALLBACK_MAX_AUDIO_BYTES) {
    throw new Error(convertBlockedMessage(file.name, 'audio-too-large', opts.channels));
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  // Stage 2: stream-remux untouched video packets + AAC packets to OPFS.
  onProgress?.(0.4, 'Rebuilding video…');
  const tempName = opfsTempName();
  const dir = await navigator.storage.getDirectory();
  const handle = await dir.getFileHandle(tempName, { create: true });
  const writable = await handle.createWritable();

  const audioFile = new File([audioData as BlobPart], 'audio.m4a', { type: 'audio/mp4' });
  const videoInput = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const audioInput = new Input({ formats: ALL_FORMATS, source: new BlobSource(audioFile) });

  // HEVC parameter sets live in the sample entry (hvcC) for MKV sources, so
  // label it hvc1 for Apple players — the same relabel FFmpeg's -tag:v does.
  const outVideoConfig =
    videoDecoderConfig && videoCodec === 'hevc'
      ? { ...videoDecoderConfig, codec: videoDecoderConfig.codec.replace(/^hev1/, 'hvc1') }
      : videoDecoderConfig;

  const target = new StreamTarget(
    writable as unknown as WritableStream<import('mediabunny').StreamTargetChunk>,
    { chunked: true, chunkSize: 16 * 1024 * 1024 },
  );
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: false }),
    target,
  });

  try {
    const vTrack = await videoInput.getPrimaryVideoTrack();
    const aTrack = await audioInput.getPrimaryAudioTrack();
    if (!vTrack || !aTrack) throw new Error(`Could not rebuild ${file.name}.`);
    const aCodec = await aTrack.getCodec();
    if (aCodec !== 'aac') throw new Error(`Could not rebuild ${file.name}.`);
    const audioDecoderConfig = await aTrack.getDecoderConfig();

    const videoSource = new EncodedVideoPacketSource(videoCodec as never);
    output.addVideoTrack(videoSource, {
      rotation: rotation as never,
      flip,
      frameRate: opts.fps ?? undefined,
      decoderConfig: outVideoConfig ?? undefined,
    });
    const audioSource = new EncodedAudioPacketSource('aac');
    output.addAudioTrack(audioSource, {
      decoderConfig: audioDecoderConfig ?? undefined,
    });

    await output.start();

    const { videoShift, audioShift } = remuxShiftPlan(videoFirstTs, audioFirstTs);
    const total = durationSec > 0 ? durationSec : 0;
    let lastReport = 0;

    const pumpVideo = async () => {
      const sink = new EncodedPacketSink(vTrack);
      const timestampGuard = new GopTimestampGuard();
      let seq = 0;
      let sentMeta = false;
      for await (const pkt of sink.packets()) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const shiftedTs = timestampGuard.next(
          Math.max(0, pkt.timestamp - videoFirstTs + videoShift),
          pkt.type === 'key',
        );
        const meta =
          !sentMeta && outVideoConfig ? { decoderConfig: outVideoConfig } : undefined;
        sentMeta = true;
        await videoSource.add(
          pkt.clone({ timestamp: shiftedTs, sequenceNumber: seq++ }),
          meta,
        );
        const now = performance.now();
        if (total > 0 && now - lastReport > 150) {
          lastReport = now;
          const ratio = Math.min(1, (shiftedTs + pkt.duration) / total);
          onProgress?.(0.4 + ratio * 0.6, 'Rebuilding video…');
        }
      }
      videoSource.close();
    };

    const pumpAudio = async () => {
      const sink = new EncodedPacketSink(aTrack);
      const first = await sink.getFirstPacket();
      const baseTs = first ? first.timestamp : 0;
      let seq = 0;
      let sentMeta = false;
      for await (const pkt of sink.packets(first ?? undefined)) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const shiftedTs = Math.max(0, pkt.timestamp - baseTs + audioShift);
        const meta =
          !sentMeta && audioDecoderConfig ? { decoderConfig: audioDecoderConfig } : undefined;
        sentMeta = true;
        await audioSource.add(
          pkt.clone({ timestamp: shiftedTs, sequenceNumber: seq++ }),
          meta,
        );
      }
      audioSource.close();
    };

    await Promise.all([pumpVideo(), pumpAudio()]);
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    await output.finalize();
    onProgress?.(1, 'Rebuilding video…');
  } catch (err) {
    try {
      if (output.state === 'started' || output.state === 'pending') await output.cancel();
    } catch {
      // Ignore cleanup errors during cancel
    }
    try {
      if (!writable.locked) await writable.abort();
    } catch {
      // Already closed by StreamTarget
    }
    await deleteOpfsConversion(tempName);
    if (signal?.aborted && !isAbortError(err)) throw new DOMException('Aborted', 'AbortError');
    throw err;
  } finally {
    videoInput.dispose();
    audioInput.dispose();
  }

  const rebuilt = await handle.getFile();
  // Present the converted name/type; the bytes stay backed by the OPFS file.
  const result = new File([rebuilt], fallbackFileName(file.name), {
    type: 'video/mp4',
    lastModified: Date.now(),
  });
  opts.onTempFile?.(tempName);
  opts.onModeUsed?.('audio-fix', false);
  return result;
}
