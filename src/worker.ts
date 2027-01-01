import { mixVideos, normalizeClipToReference, type TelemetryPayload } from './mixer';
import type {
  AudioFormat,
  ClipMetadata,
  MixMode,
  MixProgress,
  MixSegment,
  OutputContainer,
  QualityPreset,
  TargetFps,
  TargetResolution,
  UsedMode,
} from './types';

export interface WorkerStartMessage {
  type: 'start';
  clips: ClipMetadata[];
  mode: MixMode;
  container: OutputContainer;
  targetResolution: TargetResolution;
  targetFps: TargetFps;
  quality: QualityPreset;
  suggestedFileName: string;
  matchLoudness?: boolean;
  fadeSec?: number;
  inbandHeaders?: boolean;
  embedCaptions?: boolean;
  exactResolution?: { width: number; height: number };
  audioOnly?: boolean;
  audioFormat?: AudioFormat;
  saveHandle?: FileSystemFileHandle | null;
  decoderAccel?: 'no-preference' | 'prefer-software';
}

export interface WorkerNormalizeMessage {
  type: 'normalize';
  clip: ClipMetadata;
  reference: ClipMetadata;
  container: OutputContainer;
  quality: QualityPreset;
}

export interface WorkerCancelMessage {
  type: 'cancel';
}

export type WorkerOutboundMessage =
  | { type: 'progress'; progress: MixProgress }
  | {
      type: 'telemetry';
      event: string;
      level: 'info' | 'warn' | 'error';
      timings?: Record<string, number | string | boolean | null>;
      context?: Record<string, unknown>;
      error?: { name: string; message: string; stack?: string; source?: string };
    }
  | {
      type: 'done';
      usedMode: UsedMode;
      fileName: string;
      bytesWritten: number;
      elapsedSec: number;
      streamedToDisk: boolean;
      segments?: MixSegment[];
      inbandHeaders?: boolean;
      hasEmbeddedCaptions?: boolean;
      buffer?: ArrayBuffer;
      mimeType?: string;
    }
  | {
      type: 'normalized';
      fileName: string;
      mimeType: string;
      buffer: ArrayBuffer;
    }
  | { type: 'cancelled' }
  | { type: 'error'; message: string };

let activeController: AbortController | null = null;

function serializeWorkerError(err: unknown, source: string) {
  if (err instanceof Error) {
    return {
      name: err.name || 'Error',
      message: err.message || String(err),
      stack: err.stack,
      source,
    };
  }
  return {
    name: 'Error',
    message: typeof err === 'string' ? err : JSON.stringify(err),
    source,
  };
}

function forwardTelemetry(payload: TelemetryPayload): void {
  const level = payload.level ?? (payload.error ? 'error' : 'info');
  self.postMessage({
    type: 'telemetry',
    event: payload.event,
    level,
    timings: payload.timings,
    context: payload.context,
    error: payload.error !== undefined ? serializeWorkerError(payload.error, 'worker') : undefined,
  } satisfies WorkerOutboundMessage);
}

self.addEventListener('error', (ev) => {
  forwardTelemetry({
    event: 'worker_uncaught_error',
    level: 'error',
    error: ev.error ?? ev.message ?? 'Uncaught Worker error',
  });
});

self.addEventListener('unhandledrejection', (ev) => {
  forwardTelemetry({
    event: 'worker_unhandled_rejection',
    level: 'error',
    error: ev.reason ?? 'Unhandled Worker rejection',
  });
});

self.addEventListener(
  'message',
  async (event: MessageEvent<WorkerStartMessage | WorkerNormalizeMessage | WorkerCancelMessage>) => {
    const msg = event.data;
    if (msg.type === 'cancel') {
      activeController?.abort();
      return;
    }

    if (msg.type === 'normalize') {
      activeController = new AbortController();
      try {
        const blob = await normalizeClipToReference({
          clip: msg.clip,
          reference: msg.reference,
          container: msg.container,
          quality: msg.quality,
          signal: activeController.signal,
          onTelemetry: forwardTelemetry,
          onProgress: (progress) => {
            self.postMessage({ type: 'progress', progress } satisfies WorkerOutboundMessage);
          },
        });
        const buffer = await blob.arrayBuffer();
        const base = msg.clip.name.replace(/\.[^.]+$/, '').replace(/(_matched)+$/i, '');
        const fileName = `${base}_matched.${msg.container}`;
        self.postMessage(
          {
            type: 'normalized',
            fileName,
            mimeType: blob.type || (msg.container === 'mkv' ? 'video/x-matroska' : 'video/mp4'),
            buffer,
          } satisfies WorkerOutboundMessage,
          { transfer: [buffer] },
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          self.postMessage({ type: 'cancelled' } satisfies WorkerOutboundMessage);
        } else {
          self.postMessage({
            type: 'error',
            message: err instanceof Error ? err.message : String(err),
          } satisfies WorkerOutboundMessage);
        }
      } finally {
        activeController = null;
      }
      return;
    }

    if (msg.type !== 'start') return;

    activeController = new AbortController();
    let writableStream: FileSystemWritableFileStream | null = null;

    try {
      if (msg.saveHandle) {
        writableStream = await msg.saveHandle.createWritable();
      }

      const result = await mixVideos({
        clips: msg.clips,
        mode: msg.mode,
        container: msg.container,
        targetResolution: msg.targetResolution,
        targetFps: msg.targetFps,
        quality: msg.quality,
        suggestedFileName: msg.suggestedFileName,
        matchLoudness: msg.matchLoudness,
        fadeSec: msg.fadeSec,
        inbandHeaders: msg.inbandHeaders,
        embedCaptions: msg.embedCaptions,
        exactResolution: msg.exactResolution,
        audioOnly: msg.audioOnly,
        audioFormat: msg.audioFormat,
        writableStream,
        decoderAccel: msg.decoderAccel,
        signal: activeController.signal,
        onTelemetry: forwardTelemetry,
        onProgress: (progress) => {
          const payload: WorkerOutboundMessage = { type: 'progress', progress };
          self.postMessage(payload);
        },
      });

      if (result.blob) {
        const buffer = await result.blob.arrayBuffer();
        const payload: WorkerOutboundMessage = {
          type: 'done',
          usedMode: result.usedMode,
          fileName: result.fileName,
          bytesWritten: result.bytesWritten,
          elapsedSec: result.elapsedSec,
          streamedToDisk: result.streamedToDisk,
          segments: result.segments,
          inbandHeaders: result.inbandHeaders,
          hasEmbeddedCaptions: result.hasEmbeddedCaptions,
          buffer,
          mimeType: result.blob.type,
        };
        self.postMessage(payload, { transfer: [buffer] });
      } else {
        const payload: WorkerOutboundMessage = {
          type: 'done',
          usedMode: result.usedMode,
          fileName: result.fileName,
          bytesWritten: result.bytesWritten,
          elapsedSec: result.elapsedSec,
          streamedToDisk: result.streamedToDisk,
          segments: result.segments,
          inbandHeaders: result.inbandHeaders,
          hasEmbeddedCaptions: result.hasEmbeddedCaptions,
        };
        self.postMessage(payload);
      }
    } catch (err) {
      // A failure before the muxer took the stream (preflight, loudness measuring, codec
      // checks) would otherwise leave the file open and locked.
      if (writableStream && !writableStream.locked) {
        try {
          await writableStream.abort();
        } catch {
          // already closed
        }
      }
      if (err instanceof DOMException && err.name === 'AbortError') {
        self.postMessage({ type: 'cancelled' } satisfies WorkerOutboundMessage);
      } else {
        self.postMessage({
          type: 'error',
          message: err instanceof Error ? err.message : String(err),
        } satisfies WorkerOutboundMessage);
      }
    } finally {
      activeController = null;
    }
  },
);
