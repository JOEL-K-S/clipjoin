import './styles.css';
import { mixVideos } from './mixer';
import { analyzeCompatibility, probeVideoFile } from './probe';
import type {
  ClipMetadata,
  CompatibilityReport,
  MixMode,
  MixProgress,
  OutputContainer,
  TargetResolution,
} from './types';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let clips: ClipMetadata[] = [];
let compat: CompatibilityReport | null = null;
let pendingInsertMode: 'intro' | 'append' | 'outro' = 'append';
let dragStartIndex: number | null = null;
let activeAbort: AbortController | null = null;
let isBusy = false;
let fallbackDownloadUrl: string | null = null;
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;

let selectedMode: MixMode = 'auto';
let selectedContainer: OutputContainer = 'mp4';
let selectedResolution: TargetResolution = 'auto';
let fileDragDepth = 0;

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

const fileInput = $<HTMLInputElement>('fileInput');
const queueList = $<HTMLDivElement>('queueList');
const addIntroBtn = $<HTMLButtonElement>('addIntroBtn');
const addVideosBtn = $<HTMLButtonElement>('addVideosBtn');
const addOutroBtn = $<HTMLButtonElement>('addOutroBtn');
const clearBtn = $<HTMLButtonElement>('clearBtn');
const mixBtn = $<HTMLButtonElement>('mixBtn');
const modeSegmented = $<HTMLDivElement>('modeSegmented');
const containerSegmented = $<HTMLDivElement>('containerSegmented');
const resSegmented = $<HTMLDivElement>('resSegmented');
const reencodeOptions = $<HTMLDivElement>('reencodeOptions');
const modeDesc = $<HTMLParagraphElement>('modeDesc');
const compatBanner = $<HTMLDivElement>('compatBanner');
const progressBox = $<HTMLDivElement>('progressBox');
const progressFill = $<HTMLDivElement>('progressFill');
const jobStatusLabel = $<HTMLSpanElement>('jobStatusLabel');
const jobPctLabel = $<HTMLSpanElement>('jobPctLabel');
const jobStageLabel = $<HTMLDivElement>('jobStageLabel');
const jobSpeedLabel = $<HTMLSpanElement>('jobSpeedLabel');
const jobTimeLabel = $<HTMLSpanElement>('jobTimeLabel');
const jobBytesLabel = $<HTMLSpanElement>('jobBytesLabel');
const jobEtaLabel = $<HTMLSpanElement>('jobEtaLabel');
const jobError = $<HTMLDivElement>('jobError');
const cancelBtn = $<HTMLButtonElement>('cancelBtn');
const downloadFallbackBtn = $<HTMLAnchorElement>('downloadFallbackBtn');
const streamBadge = $<HTMLSpanElement>('streamBadge');
const netBadge = $<HTMLSpanElement>('netBadge');
const installAppBtn = $<HTMLButtonElement>('installAppBtn');
const themeToggleBtn = $<HTMLButtonElement>('themeToggleBtn');
const dropOverlay = $<HTMLDivElement>('dropOverlay');

const ICONS = {
  check: '<svg class="sf callout-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="m7 10.2 2 2 4-4.2"/></svg>',
  warn: '<svg class="sf callout-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.2 2.6 16.2h14.8L10 3.2Z"/><path d="M10 8v4M10 14v.2"/></svg>',
  info: '<svg class="sf callout-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M10 9v4.5M10 6.5v.2"/></svg>',
  grip: '<svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><path d="M7 6h.1M7 10h.1M7 14h.1M13 6h.1M13 10h.1M13 14h.1"/></svg>',
  up: '<svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 12 10 7.5 14.5 12"/></svg>',
  down: '<svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 8 10 12.5 14.5 8"/></svg>',
  close: '<svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><path d="m6 6 8 8M14 6l-8 8"/></svg>',
  film: '<svg class="sf empty-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M7 5v14M17 5v14M3 9.5h4M3 14.5h4M17 9.5h4M17 14.5h4"/></svg>',
};

function initTheme(): void {
  const saved = localStorage.getItem('vm-theme');
  const preferred =
    saved === 'light' || saved === 'dark'
      ? saved
      : window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
  document.documentElement.dataset.theme = preferred;

  themeToggleBtn.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('vm-theme', next);
  });
}

function fmtDuration(sec: number): string {
  const rounded = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

function fmtSize(bytes: number): string {
  if (!bytes) return '0 MB';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function setStatusChip(el: HTMLElement, text: string, tone: 'ok' | 'warn'): void {
  el.className = `status-chip ${tone}`;
  const textNode = el.querySelector('.status-text');
  if (textNode) textNode.textContent = text;
}

function updateEnvironmentBadges(): void {
  const hasDiskStream = typeof window.showSaveFilePicker === 'function';
  if (hasDiskStream) {
    setStatusChip(streamBadge, 'Disk Stream', 'ok');
    streamBadge.title = 'Direct-to-disk streaming supported via File System Access API';
  } else {
    setStatusChip(streamBadge, 'Memory Save', 'warn');
    streamBadge.title = 'Use Chrome or Edge for 2h+ multi-GB direct-to-disk streaming';
  }

  const updateNet = () => {
    if (navigator.onLine) {
      setStatusChip(netBadge, 'Offline Ready', 'ok');
    } else {
      setStatusChip(netBadge, 'Offline Active', 'ok');
    }
  };
  updateNet();
  window.addEventListener('online', updateNet);
  window.addEventListener('offline', updateNet);
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e as BeforeInstallPromptEvent;
  installAppBtn.style.display = 'inline-flex';
});

installAppBtn.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  await deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  installAppBtn.style.display = 'none';
});

function setupSegmented<T extends string>(
  container: HTMLElement,
  onChange: (value: T) => void,
): void {
  container.addEventListener('click', (e) => {
    if (isBusy) return;
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.seg-btn');
    if (!btn || !btn.dataset.value) return;
    const val = btn.dataset.value as T;
    container.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-checked', String(active));
    });
    onChange(val);
  });
}

function setSegmentedDisabled(disabled: boolean): void {
  [modeSegmented, containerSegmented, resSegmented].forEach((group) => {
    group.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => {
      b.disabled = disabled;
    });
  });
}

async function appendFiles(files: File[], position: 'intro' | 'append' | 'outro'): Promise<void> {
  if (!files.length) return;
  const probed: ClipMetadata[] = [];
  const failures: string[] = [];

  compatBanner.className = 'callout';
  compatBanner.innerHTML = `${ICONS.info}<div class="callout-body">Inspecting headers for ${files.length} file(s)…</div>`;

  for (const file of files) {
    try {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      probed.push(await probeVideoFile(file, id));
    } catch (err) {
      failures.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (failures.length) {
    alert(`Some files could not be read:\n${failures.join('\n')}`);
  }

  if (position === 'intro') {
    clips = [...probed, ...clips];
  } else {
    clips = [...clips, ...probed];
  }
  recomputeAndRender();
}

function recomputeAndRender(): void {
  compat = clips.length > 0 ? analyzeCompatibility(clips) : null;
  updateModeDescription();
  renderQueue();
}

function moveClip(index: number, delta: number): void {
  const target = index + delta;
  if (target < 0 || target >= clips.length || isBusy) return;
  const copy = [...clips];
  const [item] = copy.splice(index, 1);
  copy.splice(target, 0, item);
  clips = copy;
  recomputeAndRender();
}

function removeClip(index: number): void {
  if (isBusy) return;
  clips = clips.filter((_, i) => i !== index);
  recomputeAndRender();
}

function renderQueue(): void {
  const totalDur = clips.reduce((acc, c) => acc + c.durationSec, 0);
  const totalSize = clips.reduce((acc, c) => acc + c.sizeBytes, 0);

  $<HTMLSpanElement>('statCount').textContent = String(clips.length);
  $<HTMLSpanElement>('statDuration').textContent = fmtDuration(totalDur);
  $<HTMLSpanElement>('statSize').textContent = fmtSize(totalSize);

  clearBtn.disabled = isBusy || clips.length === 0;
  mixBtn.disabled = isBusy || clips.length < 2;
  addIntroBtn.disabled = isBusy;
  addVideosBtn.disabled = isBusy;
  addOutroBtn.disabled = isBusy;
  setSegmentedDisabled(isBusy);

  if (clips.length < 2) {
    compatBanner.className = 'callout';
    compatBanner.innerHTML = `${ICONS.info}<div class="callout-body">Add at least two videos—such as an <strong>Intro</strong>, your <strong>Main</strong> video, and an <strong>Outro</strong>—to inspect compatibility.</div>`;
  } else if (compat?.canPacketCopy) {
    compatBanner.className = 'callout ok';
    compatBanner.innerHTML = `${ICONS.check}<div class="callout-body"><strong>All clips match.</strong> Instant lossless packet copy is ready with zero re-encoding.</div>`;
  } else if (compat) {
    const details = compat.reasons.map((r) => `• ${r}`).join('<br>');
    compatBanner.className = 'callout warn';
    compatBanner.innerHTML = `${ICONS.warn}<div class="callout-body"><strong>Format differences detected</strong> against <em>${compat.referenceName}</em>:<br>${details}<br>Auto mode will use hardware WebCodecs re-encoding.</div>`;
  }

  if (clips.length === 0) {
    queueList.className = 'queue is-empty';
    queueList.innerHTML = `
      <div class="empty-state">
        ${ICONS.film}
        <div class="empty-title">Drop videos to assemble your sequence</div>
        <div class="empty-sub">Add an intro, a 2-hour main video, and an outro. Files stay local and stream directly to disk.</div>
      </div>
    `;
    return;
  }

  queueList.className = 'queue';
  const refIdx = compat ? compat.referenceIndex : -1;
  const mismatched = new Set(compat ? compat.mismatchedIndices : []);

  queueList.innerHTML = '';
  clips.forEach((c, i) => {
    const row = document.createElement('div');
    row.className = 'clip-row';
    row.draggable = !isBusy;

    row.addEventListener('dragstart', () => {
      dragStartIndex = i;
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => {
      row.classList.remove('dragging');
      dragStartIndex = null;
    });
    row.addEventListener('dragover', (e) => {
      if (dragStartIndex !== null) {
        e.preventDefault();
        row.classList.add('drag-over');
      }
    });
    row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
    row.addEventListener('drop', (e) => {
      if (dragStartIndex === null) return;
      e.preventDefault();
      row.classList.remove('drag-over');
      if (dragStartIndex === i || isBusy) return;
      const copy = [...clips];
      const [moved] = copy.splice(dragStartIndex, 1);
      copy.splice(i, 0, moved);
      clips = copy;
      recomputeAndRender();
    });

    let tags = '';
    if (clips.length >= 3 && i === 0 && i !== refIdx) {
      tags += '<span class="tag tag-intro">Intro</span>';
    }
    if (i === refIdx && clips.length > 1) {
      tags += '<span class="tag tag-main">Main</span>';
    }
    if (clips.length >= 3 && i === clips.length - 1 && i !== refIdx) {
      tags += '<span class="tag tag-outro">Outro</span>';
    }
    if (mismatched.has(i)) {
      tags += '<span class="tag tag-diff">Differs</span>';
    }

    const audioTxt = c.hasAudio ? `${(c.audioCodec ?? 'audio').toUpperCase()} ${c.sampleRate ? `${Math.round(c.sampleRate / 100) / 10} kHz` : ''}` : 'Silent';
    const codecTxt = (c.videoCodec ?? '?').toUpperCase();

    row.innerHTML = `
      <div class="row-leading" title="Drag to reorder">
        ${ICONS.grip}
        <span class="order-badge">${i + 1}</span>
      </div>
      <div class="clip-body">
        <div class="clip-title-line">
          <span class="clip-name"></span>
          ${tags}
        </div>
        <div class="clip-specs">
          <span>${fmtDuration(c.durationSec)}</span>
          <span>${c.width ?? '?'}×${c.height ?? '?'}</span>
          <span>${codecTxt}${c.fps ? ` · ${c.fps} fps` : ''}</span>
          <span>${audioTxt}</span>
          <span>${fmtSize(c.sizeBytes)}</span>
        </div>
      </div>
      <div class="row-controls">
        <button type="button" class="row-icon-btn up-btn" ${i === 0 || isBusy ? 'disabled' : ''} title="Move up" aria-label="Move up">${ICONS.up}</button>
        <button type="button" class="row-icon-btn down-btn" ${i === clips.length - 1 || isBusy ? 'disabled' : ''} title="Move down" aria-label="Move down">${ICONS.down}</button>
        <button type="button" class="row-icon-btn remove rm-btn" ${isBusy ? 'disabled' : ''} title="Remove" aria-label="Remove">${ICONS.close}</button>
      </div>
    `;

    const nameEl = row.querySelector('.clip-name') as HTMLElement;
    nameEl.textContent = c.name;
    nameEl.title = c.name;
    row.querySelector('.up-btn')?.addEventListener('click', () => moveClip(i, -1));
    row.querySelector('.down-btn')?.addEventListener('click', () => moveClip(i, 1));
    row.querySelector('.rm-btn')?.addEventListener('click', () => removeClip(i));

    queueList.appendChild(row);
  });
}

function updateModeDescription(): void {
  if (selectedMode === 'auto') {
    modeDesc.textContent =
      'Performs instant lossless packet copy when clips match, or hardware WebCodecs re-encoding when formats differ.';
    reencodeOptions.style.display = compat && !compat.canPacketCopy ? 'flex' : 'none';
  } else if (selectedMode === 'copy') {
    modeDesc.textContent =
      'Zero re-encoding. Fastest possible merge; requires identical codecs, dimensions, and audio settings.';
    reencodeOptions.style.display = 'none';
  } else {
    modeDesc.textContent =
      'Decodes and re-encodes every clip into a unified stream at the chosen resolution.';
    reencodeOptions.style.display = 'flex';
  }
}

function openPicker(position: 'intro' | 'append' | 'outro'): void {
  if (isBusy) return;
  pendingInsertMode = position;
  fileInput.value = '';
  fileInput.click();
}

addIntroBtn.addEventListener('click', () => openPicker('intro'));
addVideosBtn.addEventListener('click', () => openPicker('append'));
addOutroBtn.addEventListener('click', () => openPicker('outro'));

fileInput.addEventListener('change', async () => {
  const files = Array.from(fileInput.files ?? []);
  await appendFiles(files, pendingInsertMode);
});

clearBtn.addEventListener('click', () => {
  if (isBusy) return;
  clips = [];
  compat = null;
  updateModeDescription();
  renderQueue();
});

// Window-wide file drag & drop
window.addEventListener('dragenter', (e) => {
  if (dragStartIndex === null && !isBusy && e.dataTransfer?.types.includes('Files')) {
    fileDragDepth++;
    dropOverlay.classList.add('visible');
  }
});

window.addEventListener('dragover', (e) => {
  if (dragStartIndex === null && !isBusy && e.dataTransfer?.types.includes('Files')) {
    e.preventDefault();
  }
});

window.addEventListener('dragleave', () => {
  if (fileDragDepth > 0) {
    fileDragDepth--;
    if (fileDragDepth === 0) dropOverlay.classList.remove('visible');
  }
});

window.addEventListener('drop', async (e) => {
  fileDragDepth = 0;
  dropOverlay.classList.remove('visible');
  if (dragStartIndex !== null || isBusy) return;
  const dropped = Array.from(e.dataTransfer?.files ?? []);
  if (dropped.length) {
    e.preventDefault();
    await appendFiles(dropped, 'append');
  }
});

function updateProgressUI(p: MixProgress): void {
  progressFill.style.width = `${p.percent.toFixed(1)}%`;
  jobPctLabel.textContent = `${p.percent.toFixed(1)}%`;
  jobStageLabel.textContent = p.stage;
  jobSpeedLabel.textContent = p.speedMultiplier ? `${p.speedMultiplier.toFixed(1)}×` : '--';
  jobTimeLabel.textContent = `${p.elapsedSec.toFixed(1)}s`;
  jobBytesLabel.textContent = fmtSize(p.bytesWritten);
  jobEtaLabel.textContent = p.etaSec !== null ? fmtDuration(p.etaSec) : '--';
}

mixBtn.addEventListener('click', async () => {
  if (clips.length < 2 || isBusy) return;

  const ref = clips[compat?.referenceIndex ?? 0];
  const baseName = ref.name.replace(/\.[^.]+$/, '');
  const suggestedFileName = `${baseName}_mixed.${selectedContainer}`;

  let writableStream: FileSystemWritableFileStream | null = null;
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: suggestedFileName,
        types: [
          selectedContainer === 'mkv'
            ? { description: 'Matroska Video', accept: { 'video/x-matroska': ['.mkv'] } }
            : { description: 'MP4 Video', accept: { 'video/mp4': ['.mp4'] } },
        ],
      });
      writableStream = await handle.createWritable();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      throw err;
    }
  }

  if (fallbackDownloadUrl) {
    URL.revokeObjectURL(fallbackDownloadUrl);
    fallbackDownloadUrl = null;
  }

  isBusy = true;
  activeAbort = new AbortController();
  renderQueue();

  progressBox.classList.add('active');
  jobStatusLabel.textContent = 'Mixing…';
  jobError.style.display = 'none';
  downloadFallbackBtn.style.display = 'none';
  cancelBtn.style.display = 'inline-flex';
  cancelBtn.disabled = false;

  try {
    const result = await mixVideos({
      clips,
      mode: selectedMode,
      container: selectedContainer,
      targetResolution: selectedResolution,
      suggestedFileName,
      writableStream,
      signal: activeAbort.signal,
      onProgress: updateProgressUI,
    });

    cancelBtn.style.display = 'none';
    jobStatusLabel.textContent = `Completed · ${result.usedMode === 'copy' ? 'Lossless' : 'Re-encoded'}`;

    if (result.blob) {
      fallbackDownloadUrl = URL.createObjectURL(result.blob);
      downloadFallbackBtn.href = fallbackDownloadUrl;
      downloadFallbackBtn.download = result.fileName;
      downloadFallbackBtn.style.display = 'inline-flex';
      downloadFallbackBtn.click();
    }
  } catch (err) {
    cancelBtn.style.display = 'none';
    if (err instanceof DOMException && err.name === 'AbortError') {
      jobStatusLabel.textContent = 'Cancelled';
      jobStageLabel.textContent = 'Mixing was cancelled.';
    } else {
      jobStatusLabel.textContent = 'Export Failed';
      jobError.style.display = 'block';
      jobError.textContent = err instanceof Error ? err.message : String(err);
    }
  } finally {
    isBusy = false;
    activeAbort = null;
    renderQueue();
  }
});

cancelBtn.addEventListener('click', () => {
  if (!activeAbort) return;
  cancelBtn.disabled = true;
  activeAbort.abort();
});

setupSegmented<MixMode>(modeSegmented, (val) => {
  selectedMode = val;
  updateModeDescription();
});
setupSegmented<OutputContainer>(containerSegmented, (val) => {
  selectedContainer = val;
});
setupSegmented<TargetResolution>(resSegmented, (val) => {
  selectedResolution = val;
});

initTheme();
updateEnvironmentBadges();
updateModeDescription();
renderQueue();
