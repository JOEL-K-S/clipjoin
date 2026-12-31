import { MIN_RANGE_SEC } from '../trimRanges';
import type { TrimRange } from '../types';
import { fmtTimestampInput } from './format';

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

/**
 * Dimmed (trimmed-away) spans between kept ranges, as [fromSec, toSec] pairs.
 * Final Cut Pro darkens everything outside the selection; the kept region
 * stays bright inside its yellow outline.
 */
export function dimmedSpans(ranges: TrimRange[], durationSec: number): Array<[number, number]> {
  const safeDur = Math.max(0, durationSec || 0);
  const spans: Array<[number, number]> = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start > cursor) spans.push([cursor, Math.min(r.start, safeDur)]);
    cursor = Math.max(cursor, r.end);
  }
  if (cursor < safeDur) spans.push([cursor, safeDur]);
  return spans.filter(([a, b]) => b - a > 0.001);
}

export interface TrimTimelineOptions {
  durationSec: number;
  ranges: TrimRange[];
  snappedStarts: number[] | null;
  frameTime: number;
  disabled?: boolean;
  /** One decoded frame repeated along the lane, FCP filmstrip style (optional). */
  filmstripUrl?: string | null;
  onLiveChange: (ranges: TrimRange[], changedIndex: number, edge: 'start' | 'end') => void;
  onCommit: (ranges: TrimRange[]) => void;
  onFrameTimeChange: (timeSec: number) => void;
}

export interface TrimTimelineHandle {
  element: HTMLElement;
  setFrameTime: (timeSec: number) => void;
  /** Structural change (add/remove part, reset, typed input) without rebuilding the editor. */
  setRanges: (ranges: TrimRange[]) => void;
  /** Async keyframe-snap result; touches only the snap layer, never handles/focus. */
  setSnappedStarts: (starts: number[] | null) => void;
  setFilmstrip: (url: string | null) => void;
}

interface SegmentDom {
  fill: HTMLDivElement;
  startHandle: HTMLButtonElement;
  endHandle: HTMLButtonElement;
  startLabel: HTMLSpanElement;
  endLabel: HTMLSpanElement;
}

/**
 * Final Cut Pro-style trim timeline: filmstrip lane, kept region bright inside
 * a yellow selection outline with chunky grip handles, trimmed-away regions
 * dimmed, white playhead, in/out timecode labels under the handles.
 *
 * Layout stability is a design goal: the lane and label row have fixed
 * heights, labels are absolutely positioned in a reserved row, and drags
 * update styles in place — nothing here can change the editor's height or
 * steal pointer capture/focus mid-trim.
 */
export function createTrimTimeline(opts: TrimTimelineOptions): TrimTimelineHandle {
  const safeDur = Math.max(MIN_RANGE_SEC, opts.durationSec || 0);
  let liveRanges = opts.ranges.map((r) => ({ ...r }));
  let snappedStarts = opts.snappedStarts;
  let currentFrameTime = Math.min(safeDur, Math.max(0, opts.frameTime));
  let isDragging = false;

  const root = document.createElement('div');
  root.className = `trim-timeline${opts.disabled ? ' is-disabled' : ''}`;

  const track = document.createElement('div');
  track.className = 'trim-timeline-track';
  track.tabIndex = opts.disabled ? -1 : 0;
  track.setAttribute('role', 'slider');
  track.setAttribute('aria-label', 'Playhead. Arrow keys move frame by frame.');
  track.setAttribute('aria-valuemin', '0');
  track.setAttribute('aria-valuemax', String(safeDur));

  const filmstrip = document.createElement('div');
  filmstrip.className = 'trim-tl-filmstrip';
  const dimLayer = document.createElement('div');
  dimLayer.className = 'trim-tl-dim-layer';
  const snapLayer = document.createElement('div');
  snapLayer.className = 'trim-tl-snap-layer';
  const segmentLayer = document.createElement('div');
  segmentLayer.className = 'trim-tl-segment-layer';
  track.append(filmstrip, dimLayer, snapLayer, segmentLayer);

  const hoverLine = document.createElement('div');
  hoverLine.className = 'trim-tl-hover';
  hoverLine.style.display = 'none';
  const tooltip = document.createElement('div');
  tooltip.className = 'trim-tl-tooltip';
  tooltip.style.display = 'none';

  const playhead = document.createElement('div');
  playhead.className = 'trim-tl-playhead';
  playhead.title = 'Playhead — click or drag on the timeline to scrub';
  track.append(hoverLine, playhead, tooltip);

  // Reserved fixed-height row: in/out labels live here so they can never
  // push the layout around while values change.
  const labelRow = document.createElement('div');
  labelRow.className = 'trim-tl-labels';
  labelRow.setAttribute('aria-hidden', 'true');

  const setFilmstrip = (url: string | null) => {
    filmstrip.style.backgroundImage = url ? `url("${url}")` : '';
    filmstrip.classList.toggle('has-frames', Boolean(url));
  };
  setFilmstrip(opts.filmstripUrl ?? null);

  const updatePlayheadDom = (t: number) => {
    currentFrameTime = Math.min(safeDur, Math.max(0, t));
    playhead.style.left = `${timeToPercent(currentFrameTime, safeDur)}%`;
    track.setAttribute('aria-valuenow', String(Math.round(currentFrameTime * 10) / 10));
    track.setAttribute('aria-valuetext', fmtTimestampInput(currentFrameTime));
  };

  const labelLeft = (pct: number) => `clamp(26px, ${pct}%, calc(100% - 26px))`;

  const syncDimLayer = () => {
    const spans = dimmedSpans(liveRanges, safeDur);
    while (dimLayer.children.length > spans.length) dimLayer.lastElementChild?.remove();
    spans.forEach(([from, to], idx) => {
      let el = dimLayer.children[idx] as HTMLDivElement | undefined;
      if (!el) {
        el = document.createElement('div');
        el.className = 'trim-tl-dim';
        dimLayer.appendChild(el);
      }
      el.style.left = `${timeToPercent(from, safeDur)}%`;
      el.style.width = `${Math.max(0, timeToPercent(to, safeDur) - timeToPercent(from, safeDur))}%`;
    });
  };

  const syncSnapLayer = () => {
    snapLayer.innerHTML = '';
    liveRanges.forEach((r, k) => {
      const snapped = snappedStarts?.[k];
      if (snapped === undefined || r.start - snapped <= 0.05) return;
      const bridge = document.createElement('div');
      bridge.className = 'trim-tl-snap-bridge';
      bridge.title = `Lossless cut starts at ${fmtTimestampInput(snapped)} (nearest keyframe)`;
      bridge.style.left = `${timeToPercent(snapped, safeDur)}%`;
      bridge.style.width = `${Math.max(0, timeToPercent(r.start, safeDur) - timeToPercent(snapped, safeDur))}%`;
      const tick = document.createElement('div');
      tick.className = 'trim-tl-snap-tick';
      tick.title = bridge.title;
      tick.style.left = `${timeToPercent(snapped, safeDur)}%`;
      snapLayer.append(bridge, tick);
    });
  };

  let segmentDoms: SegmentDom[] = [];

  const syncSegmentDom = (k: number) => {
    const dom = segmentDoms[k];
    const r = liveRanges[k];
    if (!dom || !r) return;
    const leftPct = timeToPercent(r.start, safeDur);
    const rightPct = timeToPercent(r.end, safeDur);

    dom.fill.style.left = `${leftPct}%`;
    dom.fill.style.width = `${Math.max(0, rightPct - leftPct)}%`;
    dom.startHandle.style.left = `${leftPct}%`;
    dom.endHandle.style.left = `${rightPct}%`;
    dom.startLabel.style.left = labelLeft(leftPct);
    dom.endLabel.style.left = labelLeft(rightPct);
    dom.startLabel.textContent = fmtTimestampInput(r.start);
    dom.endLabel.textContent = fmtTimestampInput(r.end);

    const bounds = dragRangeBounds(liveRanges, k, safeDur);
    dom.startHandle.setAttribute('aria-valuemin', String(bounds.minStart));
    dom.startHandle.setAttribute('aria-valuemax', String(Math.max(bounds.minStart, r.end - MIN_RANGE_SEC)));
    dom.startHandle.setAttribute('aria-valuenow', String(r.start));
    dom.startHandle.setAttribute('aria-valuetext', fmtTimestampInput(r.start));
    dom.startHandle.title = `Part ${k + 1} start: ${fmtTimestampInput(r.start)}`;

    dom.endHandle.setAttribute('aria-valuemin', String(Math.min(bounds.maxEnd, r.start + MIN_RANGE_SEC)));
    dom.endHandle.setAttribute('aria-valuemax', String(bounds.maxEnd));
    dom.endHandle.setAttribute('aria-valuenow', String(r.end));
    dom.endHandle.setAttribute('aria-valuetext', fmtTimestampInput(r.end));
    dom.endHandle.title = `Part ${k + 1} end: ${fmtTimestampInput(r.end)}`;
  };

  const syncAll = () => {
    liveRanges.forEach((_, k) => syncSegmentDom(k));
    syncDimLayer();
    syncSnapLayer();
  };

  const showTooltipAt = (timeSec: number, prefix = '') => {
    const pct = timeToPercent(timeSec, safeDur);
    hoverLine.style.display = 'block';
    hoverLine.style.left = `${pct}%`;
    tooltip.style.display = 'block';
    tooltip.style.left = `clamp(44px, ${pct}%, calc(100% - 44px))`;
    tooltip.textContent = `${prefix}${fmtTimestampInput(timeSec)}`;
  };

  const hideTooltip = () => {
    if (isDragging) return;
    hoverLine.style.display = 'none';
    tooltip.style.display = 'none';
  };

  const buildSegments = () => {
    segmentLayer.innerHTML = '';
    labelRow.innerHTML = '';
    segmentDoms = liveRanges.map((r, k) => {
      const fill = document.createElement('div');
      fill.className = 'trim-tl-segment';
      if (liveRanges.length > 1) {
        const badge = document.createElement('span');
        badge.className = 'trim-tl-seg-label';
        badge.textContent = `${k + 1}`;
        fill.appendChild(badge);
      }
      segmentLayer.appendChild(fill);

      const makeHandle = (edge: 'start' | 'end'): HTMLButtonElement => {
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = `trim-tl-handle is-${edge}`;
        handle.dataset.handle = `${k}:${edge}`;
        handle.disabled = Boolean(opts.disabled);
        handle.setAttribute('role', 'slider');
        handle.setAttribute(
          'aria-label',
          liveRanges.length > 1 ? `Part ${k + 1} ${edge}` : edge === 'start' ? 'Trim start' : 'Trim end',
        );
        const grip = document.createElement('span');
        grip.className = 'trim-tl-grip';
        grip.setAttribute('aria-hidden', 'true');
        handle.appendChild(grip);

        handle.addEventListener('pointerdown', (ev) => {
          if (opts.disabled || ev.button !== 0) return;
          ev.preventDefault();
          ev.stopPropagation();
          handle.focus({ preventScroll: true });

          isDragging = true;
          handle.classList.add('is-dragging');
          handle.setPointerCapture(ev.pointerId);

          const rect = track.getBoundingClientRect();
          let lastX = ev.clientX;
          let rawTime = liveRanges[k][edge];
          const prefix = liveRanges.length > 1 ? `Part ${k + 1} ${edge} ` : edge === 'start' ? 'Start ' : 'End ';
          showTooltipAt(rawTime, prefix);
          // Preview frame follows the dragged edge from the first moment.
          opts.onLiveChange(liveRanges.map((item) => ({ ...item })), k, edge);

          const onMove = (moveEv: PointerEvent) => {
            const dx = moveEv.clientX - lastX;
            lastX = moveEv.clientX;
            const delta = scaleDragDeltaSec(dx, rect.width, safeDur, moveEv.shiftKey);
            rawTime = Math.min(safeDur, Math.max(0, rawTime + delta));
            liveRanges = clampDraggedTime(liveRanges, k, edge, rawTime, safeDur);
            // Keep rawTime synced to the clamped boundary so reversing direction responds at once.
            rawTime = liveRanges[k][edge];
            syncSegmentDom(k);
            syncDimLayer();
            syncSnapLayer();
            showTooltipAt(rawTime, prefix);
            opts.onLiveChange(liveRanges.map((item) => ({ ...item })), k, edge);
          };

          const endDrag = () => {
            isDragging = false;
            handle.classList.remove('is-dragging');
            handle.removeEventListener('pointermove', onMove);
            handle.removeEventListener('pointerup', endDrag);
            handle.removeEventListener('pointercancel', endDrag);
            hideTooltip();
            opts.onCommit(liveRanges.map((item) => ({ ...item })));
          };

          handle.addEventListener('pointermove', onMove);
          handle.addEventListener('pointerup', endDrag);
          handle.addEventListener('pointercancel', endDrag);
        });

        handle.addEventListener('keydown', (ev) => {
          if (opts.disabled) return;
          if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End') return;
          ev.preventDefault();
          const bounds = dragRangeBounds(liveRanges, k, safeDur);
          const current = liveRanges[k][edge];
          const step = ev.shiftKey ? 5 : 0.1;
          const candidate =
            ev.key === 'Home'
              ? edge === 'start'
                ? bounds.minStart
                : liveRanges[k].start + MIN_RANGE_SEC
              : ev.key === 'End'
                ? edge === 'end'
                  ? bounds.maxEnd
                  : liveRanges[k].end - MIN_RANGE_SEC
                : current + (ev.key === 'ArrowRight' ? step : -step);
          liveRanges = clampDraggedTime(liveRanges, k, edge, candidate, safeDur);
          syncSegmentDom(k);
          syncDimLayer();
          syncSnapLayer();
          opts.onLiveChange(liveRanges.map((item) => ({ ...item })), k, edge);
          opts.onCommit(liveRanges.map((item) => ({ ...item })));
        });

        segmentLayer.appendChild(handle);
        return handle;
      };

      const startHandle = makeHandle('start');
      const endHandle = makeHandle('end');
      const startLabel = document.createElement('span');
      startLabel.className = 'trim-tl-io-label is-start';
      const endLabel = document.createElement('span');
      endLabel.className = 'trim-tl-io-label is-end';
      labelRow.append(startLabel, endLabel);
      void r;
      return { fill, startHandle, endHandle, startLabel, endLabel };
    });
    syncAll();
  };

  buildSegments();

  // Track click / scrub moves the playhead without modifying trim bounds.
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
      showTooltipAt(t);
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

  track.addEventListener('keydown', (ev) => {
    if (opts.disabled || (ev.target as HTMLElement).closest('.trim-tl-handle')) return;
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight' && ev.key !== 'Home' && ev.key !== 'End') return;
    ev.preventDefault();
    const step = ev.shiftKey ? 5 : 0.1;
    const t =
      ev.key === 'Home'
        ? 0
        : ev.key === 'End'
          ? safeDur
          : currentFrameTime + (ev.key === 'ArrowRight' ? step : -step);
    const clamped = Math.min(safeDur, Math.max(0, Math.round(t * 10) / 10));
    updatePlayheadDom(clamped);
    opts.onFrameTimeChange(clamped);
  });

  track.addEventListener('pointermove', (ev) => {
    if (isDragging || opts.disabled) return;
    const rect = track.getBoundingClientRect();
    showTooltipAt(pointerXToTime(ev.clientX, rect.left, rect.width, safeDur));
  });
  track.addEventListener('pointerleave', hideTooltip);

  updatePlayheadDom(currentFrameTime);
  root.append(track, labelRow);

  return {
    element: root,
    setFrameTime: updatePlayheadDom,
    setRanges: (ranges) => {
      liveRanges = ranges.map((r) => ({ ...r }));
      buildSegments();
    },
    setSnappedStarts: (starts) => {
      snappedStarts = starts;
      syncSnapLayer();
    },
    setFilmstrip,
  };
}
