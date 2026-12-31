import { DEFAULT_CAPTION_MODEL, nextCueId } from './captions';
import type { CaptionWorkerRequest, CaptionWorkerResponse } from './captionWorker';
import { friendlyAudioCodecName } from './engine/codecHelp';
import { getRanges } from './trimRanges';
import type { CaptionCue, ClipMetadata } from './types';

export interface CaptionProgress {
  percent: number;
  stage: string;
  backend?: string;
}

export interface CaptionGenerationOptions {
  modelId?: string;
  language?: string;
  onProgress?: (progress: CaptionProgress) => void;
  signal?: AbortSignal;
}

export interface CaptionGenerationResult {
  cues: CaptionCue[];
  modelId: string;
  backend: string;
  elapsedSec: number;
}

let workerInstance: Worker | null = null;
let inFlightReject: ((err: unknown) => void) | null = null;
let inFlightRequestId: string | null = null;

function ensureWorker(): Worker {
  if (!workerInstance) {
    workerInstance = new Worker(new URL('./captionWorker.ts', import.meta.url), { type: 'module' });
  }
  return workerInstance;
}

/**
 * Terminate the caption AI worker and release any cached ONNX WASM / WebGPU memory.
 * Safe to call before starting a heavy video export on memory-constrained devices.
 */
export function unloadCaptionWorker(): void {
  if (inFlightReject) {
    const reject = inFlightReject;
    inFlightReject = null;
    inFlightRequestId = null;
    reject(new DOMException('Caption generation cancelled.', 'AbortError'));
  }
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
}

/** Generate editable captions for one clip over its currently kept trim range(s). */
export function generateClipCaptions(
  clip: ClipMetadata,
  options: CaptionGenerationOptions = {},
): Promise<CaptionGenerationResult> {
  if (!clip.hasAudio) {
    return Promise.reject(new Error('This clip has no audio track to transcribe.'));
  }
  if (!clip.canDecodeAudio) {
    return Promise.reject(
      new Error(
        `This browser can't decode the ${friendlyAudioCodecName(clip.audioCodec, clip.audioCodecString)} audio, ` +
          `so captions can't listen to it. Convert just the audio to AAC first (the video stays untouched).`,
      ),
    );
  }
  if (options.signal?.aborted) {
    return Promise.reject(new DOMException('Caption generation cancelled.', 'AbortError'));
  }
  if (inFlightRequestId) {
    return Promise.reject(new Error('Another caption job is already running. Wait or cancel it first.'));
  }

  const requestId = nextCueId();
  const modelId = options.modelId ?? DEFAULT_CAPTION_MODEL;
  const ranges = getRanges(clip);
  const worker = ensureWorker();

  return new Promise<CaptionGenerationResult>((resolve, reject) => {
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      if (forceKillTimer !== null) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      options.signal?.removeEventListener('abort', onAbort);
      if (inFlightRequestId === requestId) {
        inFlightRequestId = null;
        inFlightReject = null;
      }
    };

    const settleReject = (err: unknown): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = (): void => {
      if (settled) return;
      const abortMsg: CaptionWorkerRequest = { type: 'abort', requestId };
      try {
        worker.postMessage(abortMsg);
      } catch {
        // Worker already gone.
      }
      // ONNX WASM inference runs synchronously inside worker turns; terminate quickly if busy.
      forceKillTimer = setTimeout(() => {
        if (!settled) {
          unloadCaptionWorker();
          settleReject(new DOMException('Caption generation cancelled.', 'AbortError'));
        }
      }, 350);
    };

    const onMessage = (event: MessageEvent<CaptionWorkerResponse>): void => {
      const msg = event.data;
      if (msg.requestId !== requestId) return;

      if (msg.type === 'progress') {
        options.onProgress?.({ percent: msg.percent, stage: msg.stage, backend: msg.backend });
        return;
      }
      if (msg.type === 'result') {
        if (settled) return;
        settled = true;
        cleanup();
        resolve({
          cues: msg.cues,
          modelId: msg.modelId,
          backend: msg.backend,
          elapsedSec: msg.elapsedSec,
        });
        return;
      }
      if (msg.type === 'cancelled') {
        settleReject(new DOMException('Caption generation cancelled.', 'AbortError'));
        return;
      }
      if (msg.type === 'error') {
        const err = new Error(msg.message);
        if (msg.name) err.name = msg.name;
        settleReject(err);
      }
    };

    const onError = (event: ErrorEvent): void => {
      unloadCaptionWorker();
      settleReject(new Error(event.message || 'Caption worker crashed unexpectedly.'));
    };

    inFlightRequestId = requestId;
    inFlightReject = settleReject;

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);
    options.signal?.addEventListener('abort', onAbort, { once: true });

    const req: CaptionWorkerRequest = {
      type: 'transcribe',
      requestId,
      clipId: clip.id,
      file: clip.file,
      ranges,
      modelId,
      language: options.language,
    };
    worker.postMessage(req);
  });
}
