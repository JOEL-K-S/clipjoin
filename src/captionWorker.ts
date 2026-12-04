import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from 'mediabunny';
import type { AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import {
  asrChunksToCues,
  CAPTION_MODELS,
  CAPTION_SAMPLE_RATE,
  type AsrChunk,
} from './captions';
import { extractMonoFloat32 } from './engine/audio';
import type { CaptionCue, TrimRange } from './types';

export type CaptionWorkerRequest =
  | {
      type: 'transcribe';
      requestId: string;
      clipId: string;
      file: File;
      ranges: TrimRange[];
      modelId: string;
      language?: string;
    }
  | {
      type: 'abort';
      requestId: string;
    }
  | {
      type: 'dispose';
    };

export type CaptionWorkerResponse =
  | {
      type: 'progress';
      requestId: string;
      clipId: string;
      percent: number;
      stage: string;
      backend?: string;
    }
  | {
      type: 'result';
      requestId: string;
      clipId: string;
      cues: CaptionCue[];
      modelId: string;
      backend: string;
      elapsedSec: number;
    }
  | {
      type: 'cancelled';
      requestId: string;
      clipId: string;
    }
  | {
      type: 'error';
      requestId: string;
      clipId: string;
      message: string;
      name?: string;
    };

let cachedModelId: string | null = null;
let cachedBackend: string | null = null;
let cachedPipeline: AutomaticSpeechRecognitionPipeline | null = null;
let activeAbort: { requestId: string; controller: AbortController } | null = null;

function post(msg: CaptionWorkerResponse): void {
  self.postMessage(msg);
}

async function detectWebGpu(): Promise<boolean> {
  try {
    const gpu = (navigator as unknown as { gpu?: { requestAdapter?: () => Promise<unknown | null> } }).gpu;
    if (!gpu?.requestAdapter) return false;
    const adapter = await gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function extractConcatMono16k(
  file: File,
  ranges: TrimRange[],
  signal: AbortSignal,
  onProgress: (fraction: number) => void,
): Promise<Float32Array> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) {
      throw new Error('This clip has no audio track to caption.');
    }
    const canDecode = await track.canDecode();
    if (!canDecode) {
      throw new Error('Browser cannot decode this audio codec for captioning.');
    }

    const first = await track.getFirstTimestamp();
    const sink = new AudioSampleSink(track);
    const totalDur = Math.max(
      0.001,
      ranges.reduce((sum, r) => sum + Math.max(0, r.end - r.start), 0),
    );
    const pieces: Float32Array[] = [];
    let totalLen = 0;
    let processedDur = 0;

    for (const r of ranges) {
      const dur = Math.max(0, r.end - r.start);
      if (dur <= 0) continue;
      const ws = first + Math.max(0, r.start);
      const we = first + Math.max(r.start, r.end);

      for await (const sample of sink.samples(ws, we)) {
        try {
          if (signal.aborted) {
            throw new DOMException('Caption generation cancelled.', 'AbortError');
          }
          const mono = extractMonoFloat32(sample, CAPTION_SAMPLE_RATE, ws, we);
          if (mono.length > 0) {
            pieces.push(mono);
            totalLen += mono.length;
          }
          const covered = Math.max(0, Math.min(we, sample.timestamp + (sample.duration || 0)) - ws);
          onProgress(Math.min(1, (processedDur + covered) / totalDur));
        } finally {
          sample.close();
        }
      }
      processedDur += dur;
      onProgress(Math.min(1, processedDur / totalDur));
    }

    if (totalLen === 0) {
      throw new Error('No audio samples were decoded from the kept trim range.');
    }

    const joined = new Float32Array(totalLen);
    let offset = 0;
    for (const piece of pieces) {
      joined.set(piece, offset);
      offset += piece.length;
    }
    return joined;
  } finally {
    input.dispose();
  }
}

async function getTranscriber(
  modelId: string,
  requestId: string,
  clipId: string,
  signal: AbortSignal,
): Promise<{ pipe: AutomaticSpeechRecognitionPipeline; backend: string }> {
  if (cachedPipeline && cachedModelId === modelId && cachedBackend) {
    return { pipe: cachedPipeline, backend: cachedBackend };
  }

  if (cachedPipeline) {
    try {
      await cachedPipeline.dispose();
    } catch {
      // Ignore disposal cleanup errors when swapping models.
    }
    cachedPipeline = null;
    cachedModelId = null;
    cachedBackend = null;
  }

  const transformers = await import('@huggingface/transformers');
  transformers.env.allowLocalModels = false;

  const hasWebGpu = await detectWebGpu();
  const candidates: Array<'webgpu' | 'wasm'> = hasWebGpu ? ['webgpu', 'wasm'] : ['wasm'];
  const fileProgress = new Map<string, { loaded: number; total: number }>();

  let lastError: unknown = null;
  for (const backend of candidates) {
    if (signal.aborted) {
      throw new DOMException('Caption generation cancelled.', 'AbortError');
    }
    try {
      post({
        type: 'progress',
        requestId,
        clipId,
        percent: 25,
        stage: `Loading ${modelId.split('/').pop() ?? modelId} (${backend.toUpperCase()})…`,
        backend,
      });

      const created = await transformers.pipeline('automatic-speech-recognition', modelId, {
        device: backend,
        dtype: 'q8',
        progress_callback: (info: {
          status?: string;
          file?: string;
          progress?: number;
          loaded?: number;
          total?: number;
        }) => {
          if (signal.aborted) return;
          if (info.status === 'progress' && info.file) {
            if (typeof info.loaded === 'number' && typeof info.total === 'number' && info.total > 0) {
              fileProgress.set(info.file, { loaded: info.loaded, total: info.total });
            }
            let sumLoaded = 0;
            let sumTotal = 0;
            for (const entry of fileProgress.values()) {
              sumLoaded += entry.loaded;
              sumTotal += entry.total;
            }
            const frac = sumTotal > 0 ? sumLoaded / sumTotal : (info.progress ?? 0) / 100;
            const pct = Math.round(25 + Math.max(0, Math.min(1, frac)) * 45);
            const mbDone = sumLoaded > 0 ? `${(sumLoaded / (1024 * 1024)).toFixed(1)} MB` : '';
            const mbTotal = sumTotal > 0 ? ` / ${(sumTotal / (1024 * 1024)).toFixed(0)} MB` : '';
            post({
              type: 'progress',
              requestId,
              clipId,
              percent: pct,
              stage: mbDone ? `Downloading speech model (${mbDone}${mbTotal})…` : `Downloading speech model (${Math.round(frac * 100)}%)…`,
              backend,
            });
          }
        },
      });

      cachedPipeline = created;
      cachedModelId = modelId;
      cachedBackend = backend;
      return { pipe: created, backend };
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'Failed to initialize speech model.'));
}

async function handleTranscribe(msg: Extract<CaptionWorkerRequest, { type: 'transcribe' }>): Promise<void> {
  const controller = new AbortController();
  activeAbort = { requestId: msg.requestId, controller };
  const t0 = performance.now();

  try {
    post({
      type: 'progress',
      requestId: msg.requestId,
      clipId: msg.clipId,
      percent: 4,
      stage: 'Reading clip audio track…',
    });

    const pcm = await extractConcatMono16k(msg.file, msg.ranges, controller.signal, (frac) => {
      post({
        type: 'progress',
        requestId: msg.requestId,
        clipId: msg.clipId,
        percent: Math.round(5 + frac * 18),
        stage: 'Preparing speech audio…',
      });
    });

    if (controller.signal.aborted) {
      throw new DOMException('Caption generation cancelled.', 'AbortError');
    }

    const { pipe, backend } = await getTranscriber(msg.modelId, msg.requestId, msg.clipId, controller.signal);

    if (controller.signal.aborted) {
      throw new DOMException('Caption generation cancelled.', 'AbortError');
    }

    post({
      type: 'progress',
      requestId: msg.requestId,
      clipId: msg.clipId,
      percent: 74,
      stage: `Transcribing speech on ${backend.toUpperCase()}…`,
      backend,
    });

    const modelMeta = CAPTION_MODELS.find((m) => m.id === msg.modelId);
    const languageOption =
      modelMeta?.multilingual && msg.language && msg.language !== 'auto' ? msg.language : undefined;

    const runOptions = {
      return_timestamps: true as const,
      chunk_length_s: 30,
      stride_length_s: 5,
      ...(languageOption ? { language: languageOption, task: 'transcribe' as const } : {}),
    };

    let result: { text: string; chunks?: AsrChunk[] };
    try {
      result = (await pipe(pcm, runOptions)) as { text: string; chunks?: AsrChunk[] };
    } catch (err) {
      // Some GPU drivers fail during first inference pass even after pipeline creation; retry once on WASM.
      if (backend === 'webgpu' && !controller.signal.aborted) {
        try {
          await pipe.dispose();
        } catch {
          // Ignore disposal errors.
        }
        cachedPipeline = null;
        cachedModelId = null;
        cachedBackend = null;
        const transformers = await import('@huggingface/transformers');
        post({
          type: 'progress',
          requestId: msg.requestId,
          clipId: msg.clipId,
          percent: 76,
          stage: 'WebGPU unavailable — falling back to WASM…',
          backend: 'wasm',
        });
        const wasmPipe = await transformers.pipeline('automatic-speech-recognition', msg.modelId, {
          device: 'wasm',
          dtype: 'q8',
        });
        cachedPipeline = wasmPipe;
        cachedModelId = msg.modelId;
        cachedBackend = 'wasm';
        result = (await wasmPipe(pcm, runOptions)) as { text: string; chunks?: AsrChunk[] };
      } else {
        throw err;
      }
    }

    if (controller.signal.aborted) {
      throw new DOMException('Caption generation cancelled.', 'AbortError');
    }

    const cues = asrChunksToCues(result.chunks ?? [], msg.ranges, result.text);
    const elapsedSec = (performance.now() - t0) / 1000;

    post({
      type: 'result',
      requestId: msg.requestId,
      clipId: msg.clipId,
      cues,
      modelId: msg.modelId,
      backend: cachedBackend ?? backend,
      elapsedSec,
    });
  } catch (err) {
    if ((err instanceof DOMException && err.name === 'AbortError') || controller.signal.aborted) {
      post({ type: 'cancelled', requestId: msg.requestId, clipId: msg.clipId });
    } else {
      post({
        type: 'error',
        requestId: msg.requestId,
        clipId: msg.clipId,
        message: err instanceof Error ? err.message : String(err),
        name: err instanceof Error ? err.name : undefined,
      });
    }
  } finally {
    if (activeAbort?.requestId === msg.requestId) {
      activeAbort = null;
    }
  }
}

self.onmessage = async (event: MessageEvent<CaptionWorkerRequest>) => {
  const msg = event.data;
  if (msg.type === 'abort') {
    if (activeAbort?.requestId === msg.requestId) {
      activeAbort.controller.abort();
    }
    return;
  }
  if (msg.type === 'dispose') {
    activeAbort?.controller.abort();
    if (cachedPipeline) {
      try {
        await cachedPipeline.dispose();
      } catch {
        // Ignore cleanup failure.
      }
    }
    cachedPipeline = null;
    cachedModelId = null;
    cachedBackend = null;
    return;
  }
  if (msg.type === 'transcribe') {
    await handleTranscribe(msg);
  }
};
