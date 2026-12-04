import { MIN_RANGE_SEC } from '../trimRanges';
import type { TrimRange } from '../types';
import { fmtDuration, fmtTimestampInput } from './format';

/** Clamp a timestamp to [0, durationSec] as a percentage [0, 100]. */
export function timeToPercent(timeSec: number, durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const ratio = Math.min(1, Math.max(0, timeSec / durationSec));
  return ratio * 100;
}

/** Convert a horizontal pointer coordinate on the timeline track to seconds (rounded to 0.1 s). */
export function pointerXToTime(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
  durationSec: number,
): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0 || rectWidth <= 0) return 0;
  const ratio = Math.min(1, Math.max(0, (clientX - rectLeft) / rectWidth));
  return Math.round(ratio * durationSec * 10) / 10;
}

/** Non-overlapping [minStart, maxEnd] bounds for part `index` while dragging handles. */
export function dragRangeBounds(
  ranges: TrimRange[],
  index: number,
  durationSec: number,
): { minStart: number; maxEnd: number } {
  const safeDur = Math.max(MIN_RANGE_SEC, durationSec || 0);
  const minStart = index > 0 ? ranges[index - 1].end : 0;
  const maxEnd = index < ranges.length - 1 ? ranges[index + 1].start : safeDur;
  return { minStart, maxEnd };
}

/** Return updated ranges after moving `ranges[index][edge]` to `candidateSec`, clamped safely. */
export function clampDraggedTime(
  ranges: TrimRange[],
  index: number,
  edge: 'start' | 'end',
  candidateSec: number,
  durationSec: number,
): TrimRange[] {
  const safeDur = Math.max(MIN_RANGE_SEC, durationSec || 0);
  const target = ranges[index];
  if (!target) return ranges.map((r) => ({ ...r }));

  const { minStart, maxEnd } = dragRangeBounds(ranges, index, safeDur);
  const roundTenths = (v: number) => Math.round(v * 10) / 10;

  return ranges.map((r, k) => {
    if (k !== index) return { ...r };
    if (edge === 'start') {
      const upper = Math.max(minStart, r.end - MIN_RANGE_SEC);
      const clamped = Math.min(upper, Math.max(minStart, roundTenths(candidateSec)));
      return { start: clamped, end: r.end };
    }
    const lower = Math.min(maxEnd, r.start + MIN_RANGE_SEC);
    const clamped = Math.max(lower, Math.min(maxEnd, roundTenths(candidateSec)));
    return { start: r.start, end: clamped };
  });
}

/** Scale horizontal pixel movement into a time delta (Shift = 10x finer control for long clips). */
export function scaleDragDeltaSec(
  deltaPx: number,
  rectWidth: number,
  durationSec: number,
  fineMode: boolean,
): number {
  if (rectWidth <= 0 || !Number.isFinite(durationSec) || durationSec <= 0) return 0;
  const factor = fineMode ? 0.1 : 1;
  return (deltaPx / rectWidth) * durationSec * factor;
}

export interface TrimTimelineOptions {
  durationSec: number;
  ranges: TrimRange[];
  snappedStarts: number[] | null;
  frameTime: number;
  disabled?: boolean;
  onLiveChange: (ranges: TrimRange[], changedIndex: number, edge: 'start' | 'end') => void;
  onCommit: (ranges: TrimRange[]) => void;
  onFrameTimeChange: (timeSec: number) => void;
}

export interface TrimTimelineHandle {
  element: HTMLElement;
  setFrameTime: (timeSec: number) => void;
}

interface SegmentDom {
  fill: HTMLDivElement;
  startHandle: HTMLButtonElement;
  endHandle: HTMLButtonElement;
  snapBridge: HTMLDivElement | null;
  snapTick: HTMLDivElement | null;
}

/**
 * Interactive timeline bar for a clip's kept trim ranges, keyframe-snapped cuts,
 * and clickable Frame-at playhead line. Updates DOM styles directly during drag so
 * parent queue re-renders never steal pointer capture.
 */
export function createTrimTimeline(opts: TrimTimelineOptions): TrimTimelineHandle {
  const safeDur = Math.max(MIN_RANGE_SEC, opts.durationSec || 0);
  let liveRanges = opts.ranges.map((r) => ({ ...r }));
  let currentFrameTime = Math.min(safeDur, Math.max(0, opts.frameTime));

  const root = document.createElement('div');
  root.className = `trim-timeline${opts.disabled ? ' is-disabled' : ''}`;

  const head = document.createElement('div');
  head.className = 'trim-timeline-head';
  const startAxis = document.createElement('span');
  startAxis.textContent = '00:00:00';
  const readout = document.createElement('span');
  readout.className = 'trim-timeline-readout';
  readout.textContent = `Line ${fmtTimestampInput(currentFrameTime)}`;
  const endAxis = document.createElement('span');
  endAxis.textContent = fmtDuration(opts.durationSec);
  head.append(startAxis, readout, endAxis);

  const track = document.createElement('div');
  track.className = 'trim-timeline-track';

  // Subtle quarter-duration reference ticks along the rail.
  for (const pct of [25, 50, 75]) {
    const tick = document.createElement('div');
    tick.className = 'trim-tl-grid-tick';
    tick.style.left = `${pct}%`;
    track.appendChild(tick);
  }

  const hoverLine = document.createElement('div');
  hoverLine.className = 'trim-tl-hover';
  hoverLine.style.display = 'none';
  const tooltip = document.createElement('div');
  tooltip.className = 'trim-tl-tooltip';
  tooltip.style.display = 'none';
  track.append(hoverLine, tooltip);

  const playhead = document.createElement('div');
  playhead.className = 'trim-tl-playhead';
  playhead.title = 'Current Frame at position (click or drag line)';
  track.appendChild(playhead);

  const segmentDoms: SegmentDom[] = [];
  let isDragging = false;

  const updatePlayheadDom = (t: number) => {
    currentFrameTime = Math.min(safeDur, Math.max(0, t));
    playhead.style.left = `${timeToPercent(currentFrameTime, safeDur)}%`;
    if (!isDragging) {
      readout.textContent = `Line ${fmtTimestampInput(currentFrameTime)}`;
    }
  };

  const syncSegmentDom = (k: number) => {
    const dom = segmentDoms[k];
    const r = liveRanges[k];
    if (!dom || !r) return;
    const leftPct = timeToPercent(r.start, safeDur);
    const rightPct = timeToPercent(r.end, safeDur);
    const widthPct = Math.max(0, rightPct - leftPct);

    dom.fill.style.left = `${leftPct}%`;
    dom.fill.style.width = `${widthPct}%`;
    dom.startHandle.style.left = `${leftPct}%`;
    dom.endHandle.style.left = `${rightPct}%`;

    const bounds = dragRangeBounds(liveRanges, k, safeDur);
    dom.startHandle.setAttribute('aria-valuemin', String(bounds.minStart));
    dom.startHandle.setAttribute('aria-valuemax', String(Math.max(bounds.minStart, r.end - MIN_RANGE_SEC)));
    dom.startHandle.setAttribute('aria-valuenow', String(r.start));
    dom.startHandle.title = `Part ${k + 1} start: ${fmtTimestampInput(r.start)}`;

    dom.endHandle.setAttribute('aria-valuemin', String(Math.min(bounds.maxEnd, r.start + MIN_RANGE_SEC)));
    dom.endHandle.setAttribute('aria-valuemax', String(bounds.maxEnd));
    dom.endHandle.setAttribute('aria-valuenow', String(r.end));
    dom.endHandle.title = `Part ${k + 1} end: ${fmtTimestampInput(r.end)}`;

    const snapped = opts.snappedStarts?.[k];
    if (dom.snapBridge && dom.snapTick && snapped !== undefined) {
      const visible = r.start - snapped > 0.05;
      dom.snapBridge.style.display = visible ? 'block' : 'none';
      dom.snapTick.style.display = visible ? 'block' : 'none';
      if (visible) {
        const snapPct = timeToPercent(snapped, safeDur);
        dom.snapBridge.style.left = `${snapPct}%`;
        dom.snapBridge.style.width = `${Math.max(0, leftPct - snapPct)}%`;
        dom.snapTick.style.left = `${snapPct}%`;
      }
    }
  };

  const showTooltipAt = (timeSec: number, prefix = '') => {
    const pct = timeToPercent(timeSec, safeDur);
    hoverLine.style.display = 'block';
    hoverLine.style.left = `${pct}%`;
    tooltip.style.display = 'block';
    tooltip.style.left = `${Math.min(94, Math.max(6, pct))}%`;
    tooltip.textContent = `${prefix}${fmtTimestampInput(timeSec)}`;
    readout.textContent = `${prefix}${fmtTimestampInput(timeSec)}`;
  };

  const hideTooltip = () => {
    if (isDragging) return;
    hoverLine.style.display = 'none';
    tooltip.style.display = 'none';
    readout.textContent = `Line ${fmtTimestampInput(currentFrameTime)}`;
  };

  liveRanges.forEach((r, k) => {
    const snapTime = opts.snappedStarts?.[k];
    let snapBridge: HTMLDivElement | null = null;
    let snapTick: HTMLDivElement | null = null;
    if (snapTime !== undefined && r.start - snapTime > 0.05) {
      snapBridge = document.createElement('div');
      snapBridge.className = 'trim-tl-snap-bridge';
      snapBridge.title = `Lossless cut starts at ${fmtTimestampInput(snapTime)} (nearest keyframe)`;
      snapTick = document.createElement('div');
      snapTick.className = 'trim-tl-snap-tick';
      snapTick.title = snapBridge.title;
      track.append(snapBridge, snapTick);
    }

    const fill = document.createElement('div');
    fill.className = 'trim-tl-segment';
    if (liveRanges.length > 1) {
      const badge = document.createElement('span');
      badge.className = 'trim-tl-seg-label';
      badge.textContent = `P${k + 1}`;
      fill.appendChild(badge);
    }
    track.appendChild(fill);

    const makeHandle = (edge: 'start' | 'end'): HTMLButtonElement => {
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = `trim-tl-handle is-${edge}`;
      handle.dataset.handle = `${k}:${edge}`;
      handle.disabled = Boolean(opts.disabled);
      handle.setAttribute('role', 'slider');
      handle.setAttribute('aria-label', `Part ${k + 1} ${edge}`);

      handle.addEventListener('pointerdown', (ev) => {
        if (opts.disabled || ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();

        isDragging = true;
        handle.classList.add('is-dragging');
        handle.setPointerCapture(ev.pointerId);

        const rect = track.getBoundingClientRect();
        let lastX = ev.clientX;
        let rawTime = liveRanges[k][edge];
        showTooltipAt(rawTime, `P${k + 1} ${edge === 'start' ? 'Start' : 'End'} `);

        const onMove = (moveEv: PointerEvent) => {
          const dx = moveEv.clientX - lastX;
          lastX = moveEv.clientX;
          const delta = scaleDragDeltaSec(dx, rect.width, safeDur, moveEv.shiftKey);
          rawTime = Math.min(safeDur, Math.max(0, rawTime + delta));
          const next = clampDraggedTime(liveRanges, k, edge, rawTime, safeDur);
          liveRanges = next;
          // Keep rawTime synced to the clamped boundary so reversing direction responds at once.
          rawTime = liveRanges[k][edge];
          syncSegmentDom(k);
          showTooltipAt(rawTime, `P${k + 1} ${edge === 'start' ? 'Start' : 'End'} `);
          opts.onLiveChange(liveRanges.map((item) => ({ ...item })), k, edge);
        };

        const endDrag = () => {
          isDragging = false;
          handle.classList.remove('is-dragging');
          handle.removeEventListener('pointermove', onMove);
          handle.removeEventListener('pointerup', onUp);
          handle.removeEventListener('pointercancel', onUp);
          hideTooltip();
          opts.onCommit(liveRanges.map((item) => ({ ...item })));
        };

        const onUp = () => endDrag();
        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
        handle.addEventListener('pointercancel', onUp);
      });

      handle.addEventListener('keydown', (ev) => {
        if (opts.disabled) return;
        if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
        ev.preventDefault();
        const step = ev.shiftKey ? 5 : 0.1;
        const delta = ev.key === 'ArrowRight' ? step : -step;
        liveRanges = clampDraggedTime(liveRanges, k, edge, liveRanges[k][edge] + delta, safeDur);
        syncSegmentDom(k);
        opts.onCommit(liveRanges.map((item) => ({ ...item })));
      });

      track.appendChild(handle);
      return handle;
    };

    const startHandle = makeHandle('start');
    const endHandle = makeHandle('end');
    segmentDoms.push({ fill, startHandle, endHandle, snapBridge, snapTick });
    syncSegmentDom(k);
  });

  // Track click / scrub sets the vertical Frame-at line without modifying trim bounds.
  track.addEventListener('pointerdown', (ev) => {
    if (opts.disabled || ev.button !== 0) return;
    if ((ev.target as HTMLElement).closest('.trim-tl-handle')) return;
    ev.preventDefault();

    isDragging = true;
    track.setPointerCapture(ev.pointerId);
    const rect = track.getBoundingClientRect();

    const applyAt = (clientX: number) => {
      const t = pointerXToTime(clientX, rect.left, rect.width, safeDur);
      updatePlayheadDom(t);
      showTooltipAt(t, 'Frame ');
      opts.onFrameTimeChange(t);
    };
    applyAt(ev.clientX);

    const onMove = (moveEv: PointerEvent) => applyAt(moveEv.clientX);
    const endScrub = () => {
      isDragging = false;
      track.removeEventListener('pointermove', onMove);
      track.removeEventListener('pointerup', endScrub);
      track.removeEventListener('pointercancel', endScrub);
      hideTooltip();
    };
    track.addEventListener('pointermove', onMove);
    track.addEventListener('pointerup', endScrub);
    track.addEventListener('pointercancel', endScrub);
  });

  track.addEventListener('pointermove', (ev) => {
    if (isDragging || opts.disabled) return;
    const rect = track.getBoundingClientRect();
    const t = pointerXToTime(ev.clientX, rect.left, rect.width, safeDur);
    showTooltipAt(t);
  });
  track.addEventListener('pointerleave', hideTooltip);

  const hasSnaps = Boolean(opts.snappedStarts?.some((s, idx) => s !== undefined && liveRanges[idx].start - s > 0.05));
  const hint = document.createElement('div');
  hint.className = 'trim-timeline-hint';
  hint.textContent = hasSnaps
    ? 'Drag handles to trim (Shift = fine) · Click line for Frame at · Amber tick = lossless keyframe start'
    : 'Drag handles to trim (Shift = fine) · Click line for Frame at · Arrow keys nudge focused handle';

  updatePlayheadDom(currentFrameTime);
  root.append(head, track, hint);

  return {
    element: root,
    setFrameTime: updatePlayheadDom,
  };
}
