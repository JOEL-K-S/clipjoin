import { mixVideos } from './mixer';
import type {
  ClipMetadata,
  MixMode,
  MixProgress,
  OutputContainer,
  QualityPreset,
  TargetResolution,
} from './types';

export interface WorkerStartMessage {
  type: 'start';
  clips: ClipMetadata[];
  mode: MixMode;
  container: OutputContainer;
  targetResolution: TargetResolution;
  quality: QualityPreset;
  suggestedFileName: string;
  saveHandle?: FileSystemFileHandle | null;
}

export interface WorkerCancelMessage {
  type: 'cancel';
}

export type WorkerOutboundMessage =
  | { type: 'progress'; progress: MixProgress }
  | {
      type: 'done';
      usedMode: 'copy' | 'reencode';
      fileName: string;
      bytesWritten: number;
      elapsedSec: number;
      streamedToDisk: boolean;
      buffer?: ArrayBuffer;
      mimeType?: string;
    }
  | { type: 'cancelled' }
  | { type: 'error'; message: string };

let activeController: AbortController | null = null;

self.addEventListener('message', async (event: MessageEvent<WorkerStartMessage | WorkerCancelMessage>) => {
  const msg = event.data;
  if (msg.type === 'cancel') {
    activeController?.abort();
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
      quality: msg.quality,
      suggestedFileName: msg.suggestedFileName,
      writableStream,
      signal: activeController.signal,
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
      };
      self.postMessage(payload);
    }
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
});
