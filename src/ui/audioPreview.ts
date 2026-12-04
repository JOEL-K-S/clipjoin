import { clipGainLinear } from '../engine/preflight';
import { getRanges } from '../trimRanges';
import type { ClipMetadata, TrimRange } from '../types';

export interface PlaybackState {
  clipId: string | null;
  status: 'idle' | 'playing' | 'error';
  clipping: boolean;
  errorMessage: string | null;
}

/**
 * Pick the starting playback position given a cursor time and kept ranges.
 * If inside a kept range, starts there; if in a dropped gap, jumps to the next kept range;
 * if at or past the last kept end, wraps to the first kept range's start.
 */
export function initialPlayTime(cursorSec: number, ranges: TrimRange[]): number {
  if (ranges.length === 0) return Math.max(0, cursorSec);
  const lastEnd = ranges[ranges.length - 1].end;
  if (cursorSec >= lastEnd - 0.05) return ranges[0].start;
  for (const r of ranges) {
    if (cursorSec < r.start) return r.start;
    if (cursorSec < r.end - 0.02) return cursorSec;
  }
  return ranges[0].start;
}

/**
 * Evaluate active playback against kept trim ranges so dropped middle gaps are skipped
 * seamlessly. Returns `{ jumpTo }` when entering a gap, `'end'` at final end, or `null`.
 */
export function stepTrimPlayback(
  currentSec: number,
  ranges: TrimRange[],
): { jumpTo: number } | 'end' | null {
  if (ranges.length === 0) return null;
  const lastEnd = ranges[ranges.length - 1].end;
  if (currentSec >= lastEnd - 0.02) return 'end';
  for (let k = 0; k < ranges.length; k++) {
    const r = ranges[k];
    if (currentSec < r.start - 0.02) {
      return { jumpTo: r.start };
    }
    if (currentSec < r.end - 0.02) {
      return null;
    }
    // Reached end of range k with another part ahead: skip the dropped gap.
    if (k + 1 < ranges.length && currentSec < ranges[k + 1].start - 0.02) {
      return { jumpTo: ranges[k + 1].start };
    }
  }
  return 'end';
}

/** True when any post-gain sample meets or exceeds full-scale clipping (>= 0.99). */
export function peakExceedsClipLimit(samples: Float32Array): boolean {
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i] < 0 ? -samples[i] : samples[i];
    if (a >= 0.99) return true;
  }
  return false;
}

export interface AudioPreviewCallbacks {
  onTimeUpdate: (clipId: string, timeSec: number) => void;
  onStateChange: (state: PlaybackState) => void;
}

export interface AudioPreviewController {
  togglePlay: (clip: ClipMetadata, startSec: number) => Promise<void>;
  stop: () => void;
  setLiveGain: (clip: Pick<ClipMetadata, 'id' | 'hasAudio' | 'audioGainDb' | 'audioMuted'>) => void;
  seek: (clipId: string, timeSec: number) => void;
  updateClipRanges: (clip: ClipMetadata) => void;
  getState: () => PlaybackState;
}

/**
 * Single-active lazy Web Audio preview player backed by a hidden `<video>` element
 * streamed from disk via Blob Object URL and routed through a `GainNode` (> 0 dB boost)
 * plus `AnalyserNode` for peak-clipping detection.
 */
export function createAudioPreviewController(callbacks: AudioPreviewCallbacks): AudioPreviewController {
  let mediaEl: HTMLVideoElement | null = null;
  let audioCtx: AudioContext | null = null;
  let gainNode: GainNode | null = null;
  let analyser: AnalyserNode | null = null;
  let peakBuffer: Float32Array<ArrayBuffer> | null = null;

  let objectUrl: string | null = null;
  let activeClipId: string | null = null;
  let activeRanges: TrimRange[] = [];
  let rafId = 0;
  let clipHoldUntil = 0;

  let state: PlaybackState = {
    clipId: null,
    status: 'idle',
    clipping: false,
    errorMessage: null,
  };

  const emitState = (next: Partial<PlaybackState>) => {
    state = { ...state, ...next };
    callbacks.onStateChange({ ...state });
  };

  const ensureGraph = async () => {
    if (!mediaEl) {
      mediaEl = document.createElement('video');
      mediaEl.preload = 'metadata';
      mediaEl.playsInline = true;
      mediaEl.style.display = 'none';
      document.body.appendChild(mediaEl);

      mediaEl.addEventListener('ended', () => {
        if (activeClipId) stop();
      });
      mediaEl.addEventListener('error', () => {
        if (!activeClipId) return;
        const failedId = activeClipId;
        teardownSource();
        emitState({
          clipId: failedId,
          status: 'error',
          clipping: false,
          errorMessage: 'Browser cannot preview this audio track directly (export still works).',
        });
      });
    }

    if (!audioCtx) {
      const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx = new Ctx();
      const source = audioCtx.createMediaElementSource(mediaEl);
      gainNode = audioCtx.createGain();
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      peakBuffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      source.connect(gainNode);
      gainNode.connect(analyser);
      analyser.connect(audioCtx.destination);
    }

    if (audioCtx.state === 'suspended') {
      await audioCtx.resume();
    }
  };

  const teardownSource = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (mediaEl) {
      mediaEl.pause();
      mediaEl.removeAttribute('src');
      mediaEl.load();
    }
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
    activeClipId = null;
    activeRanges = [];
    clipHoldUntil = 0;
  };

  const stop = () => {
    if (!activeClipId && state.status === 'idle') return;
    teardownSource();
    emitState({ clipId: null, status: 'idle', clipping: false, errorMessage: null });
  };

  const tick = () => {
    if (!activeClipId || !mediaEl || mediaEl.paused) return;
    const nowTime = mediaEl.currentTime;
    const step = stepTrimPlayback(nowTime, activeRanges);
    if (step === 'end') {
      const finalEnd = activeRanges[activeRanges.length - 1]?.end ?? nowTime;
      const doneId = activeClipId;
      teardownSource();
      callbacks.onTimeUpdate(doneId, finalEnd);
      emitState({ clipId: null, status: 'idle', clipping: false, errorMessage: null });
      return;
    }
    if (step && typeof step === 'object') {
      mediaEl.currentTime = step.jumpTo;
      callbacks.onTimeUpdate(activeClipId, step.jumpTo);
    } else {
      callbacks.onTimeUpdate(activeClipId, nowTime);
    }

    if (analyser && peakBuffer) {
      analyser.getFloatTimeDomainData(peakBuffer);
      const now = performance.now();
      if (peakExceedsClipLimit(peakBuffer)) {
        clipHoldUntil = now + 450;
      }
      const nextClip = now < clipHoldUntil;
      if (nextClip !== state.clipping) {
        emitState({ clipping: nextClip });
      }
    }

    rafId = requestAnimationFrame(tick);
  };

  const setLiveGain = (clip: Pick<ClipMetadata, 'id' | 'hasAudio' | 'audioGainDb' | 'audioMuted'>) => {
    if (!audioCtx || !gainNode || activeClipId !== clip.id) return;
    const target = clipGainLinear(clip);
    gainNode.gain.setTargetAtTime(target, audioCtx.currentTime, 0.015);
  };

  const seek = (clipId: string, timeSec: number) => {
    if (!mediaEl || activeClipId !== clipId) return;
    mediaEl.currentTime = Math.max(0, timeSec);
  };

  const updateClipRanges = (clip: ClipMetadata) => {
    if (activeClipId !== clip.id) return;
    activeRanges = getRanges(clip);
  };

  const togglePlay = async (clip: ClipMetadata, startSec: number) => {
    if (!clip.hasAudio) return;
    if (activeClipId === clip.id && state.status === 'playing') {
      stop();
      return;
    }

    teardownSource();
    const myClipId = clip.id;
    activeClipId = myClipId;
    activeRanges = getRanges(clip);

    try {
      await ensureGraph();
      if (activeClipId !== myClipId || !mediaEl || !gainNode || !audioCtx) return;

      objectUrl = URL.createObjectURL(clip.file);
      mediaEl.src = objectUrl;
      gainNode.gain.setValueAtTime(clipGainLinear(clip), audioCtx.currentTime);

      const startAt = initialPlayTime(startSec, activeRanges);
      await new Promise<void>((resolve, reject) => {
        if (!mediaEl) return resolve();
        const cleanup = () => {
          mediaEl?.removeEventListener('loadedmetadata', onMeta);
          mediaEl?.removeEventListener('error', onErr);
        };
        const onMeta = () => {
          cleanup();
          resolve();
        };
        const onErr = () => {
          cleanup();
          reject(new Error('Unsupported audio preview source'));
        };
        if (mediaEl.readyState >= 1) {
          resolve();
        } else {
          mediaEl.addEventListener('loadedmetadata', onMeta, { once: true });
          mediaEl.addEventListener('error', onErr, { once: true });
        }
      });

      if (activeClipId !== myClipId || !mediaEl) return;
      mediaEl.currentTime = Math.min(startAt, mediaEl.duration || startAt);
      await mediaEl.play();
      if (activeClipId !== myClipId) return;

      emitState({ clipId: myClipId, status: 'playing', clipping: false, errorMessage: null });
      callbacks.onTimeUpdate(myClipId, mediaEl.currentTime);
      rafId = requestAnimationFrame(tick);
    } catch {
      if (activeClipId === myClipId) {
        teardownSource();
        emitState({
          clipId: myClipId,
          status: 'error',
          clipping: false,
          errorMessage: 'Browser cannot preview this audio track directly (export still works).',
        });
      }
    }
  };

  return {
    togglePlay,
    stop,
    setLiveGain,
    seek,
    updateClipRanges,
    getState: () => ({ ...state }),
  };
}
