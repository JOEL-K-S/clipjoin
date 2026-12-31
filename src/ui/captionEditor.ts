import {
  CAPTION_MODELS,
  findActiveCueIndex,
  formatEditableTimestamp,
  formatSrt,
  formatVtt,
  mergeCueWithNext,
  nextCueId,
  normalizeCues,
  parseSubtitles,
  parseTimestamp,
  sanitizeCueText,
  splitCue,
} from '../captions';
import { friendlyAudioCodecName } from '../engine/codecHelp';
import type { CaptionCue, ClipMetadata } from '../types';
import { ICONS } from './icons';

export interface CaptionJobState {
  clipId: string;
  percent: number;
  stage: string;
  backend?: string;
  error?: string | null;
}

export interface CaptionEditorOptions {
  isBusy: boolean;
  activeJob: CaptionJobState | null;
  errorForClip: string | null;
  selectedModelId: string;
  onModelChange: (modelId: string) => void;
  onGenerate: (clip: ClipMetadata) => void;
  onCancelGenerate: () => void;
  /** Convert undecodable (e.g. Dolby) audio to AAC so captions can listen. */
  onFixAudio?: (clip: ClipMetadata) => void;
  onRefresh: () => void;
  onInlineChange: () => void;
  onSeek: (clip: ClipMetadata, timeSec: number) => void;
  getCursorSec: () => number;
}

export interface MountedCaptionEditor {
  highlightTime: (timeSec: number) => void;
}

export function triggerTextDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function mountCaptionEditor(
  host: HTMLElement,
  clip: ClipMetadata,
  opts: CaptionEditorOptions,
): MountedCaptionEditor {
  const section = document.createElement('div');
  section.className = 'captions-section';

  const isGeneratingThis = opts.activeJob?.clipId === clip.id;
  const otherJobRunning = Boolean(opts.activeJob && opts.activeJob.clipId !== clip.id);
  const canTranscribe = clip.hasAudio && clip.canDecodeAudio;
  const cues = clip.captions ?? [];

  // Header bar
  const head = document.createElement('div');
  head.className = 'captions-head';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'captions-title-wrap';

  const titleEl = document.createElement('span');
  titleEl.className = 'captions-heading';
  titleEl.textContent = 'Captions';
  titleWrap.appendChild(titleEl);

  const countEl = document.createElement('span');
  countEl.className = cues.length > 0 ? 'tag tag-cc' : 'captions-subnote';
  countEl.textContent =
    cues.length > 0
      ? `${cues.length} cue${cues.length === 1 ? '' : 's'}`
      : canTranscribe
        ? 'On-device AI · ~40 MB model cached'
        : clip.hasAudio
          ? `${friendlyAudioCodecName(clip.audioCodec, clip.audioCodecString)} audio — convert it so captions can listen (import .srt/.vtt works too)`
          : 'Silent clip (import .srt/.vtt works)';
  titleWrap.appendChild(countEl);
  head.appendChild(titleWrap);

  const toolbar = document.createElement('div');
  toolbar.className = 'captions-toolbar';

  if (canTranscribe) {
    const modelSelect = document.createElement('select');
    modelSelect.className = 'caption-model-select';
    modelSelect.disabled = opts.isBusy || Boolean(opts.activeJob);
    modelSelect.setAttribute('aria-label', 'Speech caption model');
    for (const model of CAPTION_MODELS) {
      const opt = document.createElement('option');
      opt.value = model.id;
      opt.textContent = model.label;
      opt.title = model.sizeHint;
      opt.selected = model.id === opts.selectedModelId;
      modelSelect.appendChild(opt);
    }
    modelSelect.addEventListener('change', () => {
      opts.onModelChange(modelSelect.value);
    });
    toolbar.appendChild(modelSelect);

    if (isGeneratingThis) {
      const cancelGenBtn = document.createElement('button');
      cancelGenBtn.type = 'button';
      cancelGenBtn.className = 'btn-secondary btn-compact danger-text';
      cancelGenBtn.textContent = 'Stop';
      cancelGenBtn.addEventListener('click', () => opts.onCancelGenerate());
      toolbar.appendChild(cancelGenBtn);
    } else {
      const genBtn = document.createElement('button');
      genBtn.type = 'button';
      genBtn.className = 'btn-secondary btn-compact captions-gen-btn';
      genBtn.disabled = opts.isBusy || otherJobRunning;
      genBtn.textContent = cues.length > 0 ? 'Regenerate AI' : 'Auto Captions';
      genBtn.title = otherJobRunning
        ? 'Wait for the active caption job to finish'
        : 'Transcribe spoken words in kept trim ranges offline using Whisper Tiny';
      genBtn.addEventListener('click', () => opts.onGenerate(clip));
      toolbar.appendChild(genBtn);
    }
  }

  if (!canTranscribe && clip.hasAudio && opts.onFixAudio) {
    const fixBtn = document.createElement('button');
    fixBtn.type = 'button';
    fixBtn.className = 'btn-secondary btn-compact captions-fix-btn';
    fixBtn.disabled = opts.isBusy || otherJobRunning;
    fixBtn.textContent = 'Convert audio';
    fixBtn.title =
      'Convert just the audio to AAC on this device (video untouched) so captions, preview and export work';
    fixBtn.addEventListener('click', () => opts.onFixAudio?.(clip));
    toolbar.appendChild(fixBtn);
  }

  const importInput = document.createElement('input');
  importInput.type = 'file';
  importInput.accept = '.srt,.vtt,text/vtt,application/x-subrip,text/plain';
  importInput.hidden = true;
  importInput.addEventListener('change', async () => {
    const file = importInput.files?.[0];
    importInput.value = '';
    if (!file) return;
    const raw = await file.text();
    const parsed = parseSubtitles(raw);
    clip.captions = normalizeCues(parsed, clip.durationSec);
    opts.onRefresh();
  });

  const importBtn = document.createElement('button');
  importBtn.type = 'button';
  importBtn.className = 'btn-ghost btn-compact';
  importBtn.disabled = opts.isBusy || isGeneratingThis;
  importBtn.textContent = 'Import';
  importBtn.title = 'Load .srt or .vtt captions for this clip';
  importBtn.addEventListener('click', () => importInput.click());
  toolbar.appendChild(importInput);
  toolbar.appendChild(importBtn);

  if (cues.length > 0) {
    const baseName = clip.name.replace(/\.[^.]+$/, '') || 'captions';

    const dlVttBtn = document.createElement('button');
    dlVttBtn.type = 'button';
    dlVttBtn.className = 'btn-ghost btn-compact';
    dlVttBtn.textContent = '.vtt';
    dlVttBtn.title = 'Download captions for this clip as WebVTT';
    dlVttBtn.addEventListener('click', () => {
      triggerTextDownload(`${baseName}.vtt`, formatVtt(clip.captions ?? []), 'text/vtt;charset=utf-8');
    });
    toolbar.appendChild(dlVttBtn);

    const dlSrtBtn = document.createElement('button');
    dlSrtBtn.type = 'button';
    dlSrtBtn.className = 'btn-ghost btn-compact';
    dlSrtBtn.textContent = '.srt';
    dlSrtBtn.title = 'Download captions for this clip as SubRip (.srt)';
    dlSrtBtn.addEventListener('click', () => {
      triggerTextDownload(`${baseName}.srt`, formatSrt(clip.captions ?? []), 'application/x-subrip;charset=utf-8');
    });
    toolbar.appendChild(dlSrtBtn);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn-ghost btn-compact danger-text';
    clearBtn.disabled = opts.isBusy || isGeneratingThis;
    clearBtn.textContent = 'Clear';
    clearBtn.title = 'Remove all captions on this clip';
    clearBtn.addEventListener('click', () => {
      clip.captions = undefined;
      opts.onRefresh();
    });
    toolbar.appendChild(clearBtn);
  }

  head.appendChild(toolbar);
  section.appendChild(head);

  // Active transcription progress bar
  if (isGeneratingThis && opts.activeJob) {
    const progWrap = document.createElement('div');
    progWrap.className = 'captions-progress';

    const meta = document.createElement('div');
    meta.className = 'captions-progress-meta';
    const stageSpan = document.createElement('span');
    stageSpan.textContent = opts.activeJob.stage;
    const pctSpan = document.createElement('span');
    pctSpan.textContent = `${Math.max(0, Math.min(100, Math.round(opts.activeJob.percent)))}%`;
    meta.append(stageSpan, pctSpan);

    const track = document.createElement('div');
    track.className = 'progress-track';
    const fill = document.createElement('div');
    fill.className = 'progress-fill';
    fill.style.width = `${Math.max(2, Math.min(100, opts.activeJob.percent))}%`;
    track.appendChild(fill);

    progWrap.append(meta, track);
    section.appendChild(progWrap);
  }

  // Error line
  if (opts.errorForClip) {
    const errEl = document.createElement('div');
    errEl.className = 'captions-error';
    errEl.setAttribute('role', 'alert');
    errEl.textContent = opts.errorForClip;
    section.appendChild(errEl);
  }

  // Cue list + Add Cue footer
  const rowEls: HTMLElement[] = [];
  let lastActiveIdx = -1;

  if (cues.length > 0) {
    const list = document.createElement('div');
    list.className = 'cue-list';

    cues.forEach((cue, idx) => {
      const row = document.createElement('div');
      row.className = 'cue-row';
      rowEls.push(row);

      const seekBtn = document.createElement('button');
      seekBtn.type = 'button';
      seekBtn.className = 'cue-seek-btn';
      seekBtn.innerHTML = ICONS.play;
      seekBtn.title = `Jump preview to ${formatEditableTimestamp(cue.startSec)}`;
      seekBtn.setAttribute('aria-label', seekBtn.title);
      seekBtn.addEventListener('click', () => opts.onSeek(clip, cue.startSec));

      const times = document.createElement('div');
      times.className = 'cue-times';

      const startInput = document.createElement('input');
      startInput.type = 'text';
      startInput.className = 'trim-input cue-time-input';
      startInput.value = formatEditableTimestamp(cue.startSec);
      startInput.disabled = opts.isBusy;
      startInput.setAttribute('aria-label', `Cue ${idx + 1} start`);

      const dash = document.createElement('span');
      dash.className = 'cue-arrow';
      dash.textContent = '→';

      const endInput = document.createElement('input');
      endInput.type = 'text';
      endInput.className = 'trim-input cue-time-input';
      endInput.value = formatEditableTimestamp(cue.endSec);
      endInput.disabled = opts.isBusy;
      endInput.setAttribute('aria-label', `Cue ${idx + 1} end`);

      const commitTimeChange = () => {
        const parsedStart = parseTimestamp(startInput.value);
        const parsedEnd = parseTimestamp(endInput.value);
        if (parsedStart === null || parsedEnd === null) {
          startInput.value = formatEditableTimestamp(cue.startSec);
          endInput.value = formatEditableTimestamp(cue.endSec);
          return;
        }
        const boundedStart = Math.max(0, Math.min(parsedStart, Math.max(0, clip.durationSec - 0.05)));
        const boundedEnd = Math.min(clip.durationSec, Math.max(boundedStart + 0.05, parsedEnd));
        cue.startSec = boundedStart;
        cue.endSec = boundedEnd;
        clip.captions = normalizeCues(clip.captions ?? [], clip.durationSec);
        opts.onRefresh();
      };

      startInput.addEventListener('change', commitTimeChange);
      endInput.addEventListener('change', commitTimeChange);

      times.append(startInput, dash, endInput);

      const textArea = document.createElement('textarea');
      textArea.className = 'cue-text-input';
      textArea.rows = cue.text.includes('\n') ? 2 : 1;
      textArea.value = cue.text;
      textArea.disabled = opts.isBusy;
      textArea.setAttribute('aria-label', `Cue ${idx + 1} text`);
      textArea.addEventListener('input', () => {
        textArea.rows = textArea.value.includes('\n') ? 2 : 1;
        cue.text = textArea.value;
      });
      textArea.addEventListener('change', () => {
        const cleaned = sanitizeCueText(textArea.value);
        if (!cleaned) {
          clip.captions = (clip.captions ?? []).filter((x) => x.id !== cue.id);
          if (clip.captions.length === 0) clip.captions = undefined;
          opts.onRefresh();
          return;
        }
        cue.text = cleaned;
        textArea.value = cleaned;
        textArea.rows = cleaned.includes('\n') ? 2 : 1;
        clip.captions = normalizeCues(clip.captions ?? [], clip.durationSec);
        opts.onInlineChange();
      });

      const actions = document.createElement('div');
      actions.className = 'cue-actions';

      const splitBtn = document.createElement('button');
      splitBtn.type = 'button';
      splitBtn.className = 'btn-ghost btn-compact cue-act-btn';
      splitBtn.disabled = opts.isBusy || cue.endSec - cue.startSec < 0.2;
      splitBtn.textContent = 'Split';
      splitBtn.title = 'Split this caption into two at its midpoint';
      splitBtn.addEventListener('click', () => {
        clip.captions = splitCue(clip.captions ?? [], cue.id);
        opts.onRefresh();
      });
      actions.appendChild(splitBtn);

      if (idx < cues.length - 1) {
        const mergeBtn = document.createElement('button');
        mergeBtn.type = 'button';
        mergeBtn.className = 'btn-ghost btn-compact cue-act-btn';
        mergeBtn.disabled = opts.isBusy;
        mergeBtn.textContent = 'Merge';
        mergeBtn.title = 'Combine with next caption';
        mergeBtn.addEventListener('click', () => {
          clip.captions = mergeCueWithNext(clip.captions ?? [], cue.id);
          opts.onRefresh();
        });
        actions.appendChild(mergeBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'row-icon-btn cue-del-btn';
      delBtn.disabled = opts.isBusy;
      delBtn.innerHTML = ICONS.close;
      delBtn.title = 'Delete cue';
      delBtn.setAttribute('aria-label', 'Delete cue');
      delBtn.addEventListener('click', () => {
        const next = (clip.captions ?? []).filter((x) => x.id !== cue.id);
        clip.captions = next.length > 0 ? next : undefined;
        opts.onRefresh();
      });
      actions.appendChild(delBtn);

      row.append(seekBtn, times, textArea, actions);
      list.appendChild(row);
    });

    section.appendChild(list);
  }

  // Bottom bar with "+ Add cue"
  const footer = document.createElement('div');
  footer.className = 'captions-footer';
  const addCueBtn = document.createElement('button');
  addCueBtn.type = 'button';
  addCueBtn.className = 'btn-ghost btn-compact';
  addCueBtn.disabled = opts.isBusy || isGeneratingThis || clip.durationSec < 0.1;
  addCueBtn.textContent = '+ Add cue';
  addCueBtn.title = 'Insert a blank caption at the current playhead';
  addCueBtn.addEventListener('click', () => {
    const cur = Math.max(0, Math.min(opts.getCursorSec(), Math.max(0, clip.durationSec - 0.2)));
    const end = Math.min(clip.durationSec, cur + 2.5);
    const nextCue: CaptionCue = {
      id: nextCueId(),
      startSec: cur,
      endSec: Math.max(end, cur + 0.2),
      text: 'New caption',
    };
    clip.captions = normalizeCues([...(clip.captions ?? []), nextCue], clip.durationSec);
    opts.onRefresh();
  });
  footer.appendChild(addCueBtn);
  section.appendChild(footer);

  host.appendChild(section);

  return {
    highlightTime: (timeSec: number) => {
      if (rowEls.length === 0) return;
      const idx = findActiveCueIndex(cues, timeSec);
      if (idx === lastActiveIdx) return;
      if (lastActiveIdx >= 0 && rowEls[lastActiveIdx]) {
        rowEls[lastActiveIdx].classList.remove('is-active');
      }
      lastActiveIdx = idx;
      if (idx >= 0 && rowEls[idx]) {
        const rowEl = rowEls[idx];
        rowEl.classList.add('is-active');
        const listEl = rowEl.parentElement;
        if (listEl) {
          const top = rowEl.offsetTop - listEl.offsetTop;
          const bottom = top + rowEl.offsetHeight;
          if (top < listEl.scrollTop) listEl.scrollTop = top;
          else if (bottom > listEl.scrollTop + listEl.clientHeight) {
            listEl.scrollTop = bottom - listEl.clientHeight;
          }
        }
      }
    },
  };
}
