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
const mixModeSelect = $<HTMLSelectElement>('mixMode');
const containerSelect = $<HTMLSelectElement>('outputContainer');
const targetResSelect = $<HTMLSelectElement>('targetRes');
const reencodeOptions = $<HTMLDivElement>('reencodeOptions');
const modeDesc = $<HTMLDivElement>('modeDesc');
const compatBanner = $<HTMLDivElement>('compatBanner');
const progressBox = $<HTMLDivElement>('progressBox');
const progressFill = $<HTMLDivElement>('progressFill');
const jobStatusLabel = $<HTMLElement>('jobStatusLabel');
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

function updateEnvironmentBadges(): void {
  const hasDiskStream = typeof window.showSaveFilePicker === 'function';
  if (hasDiskStream) {
    streamBadge.textContent = 'Direct-to-Disk Streaming Ready';
    streamBadge.className = 'pill ok';
  } else {
    streamBadge.textContent = 'In-Memory Save (Use Chrome/Edge for 2h+ files)';
    streamBadge.className = 'pill warn';
  }

  const updateNet = () => {
    if (navigator.onLine) {
      netBadge.textContent = 'Online (Offline Ready)';
      netBadge.className = 'pill ok';
    } else {
      netBadge.textContent = 'Offline Mode Active';
      netBadge.className = 'pill ok';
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

async function appendFiles(files: File[], position: 'intro' | 'append' | 'outro'): Promise<void> {
  if (!files.length) return;
  const probed: ClipMetadata[] = [];
  const failures: string[] = [];

  compatBanner.className = 'compat-box';
  compatBanner.textContent = `Inspecting headers for ${files.length} file(s)...`;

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

  $<HTMLDivElement>('statCount').textContent = String(clips.length);
  $<HTMLDivElement>('statDuration').textContent = fmtDuration(totalDur);
  $<HTMLDivElement>('statSize').textContent = fmtSize(totalSize);
  clearBtn.disabled = isBusy || clips.length === 0;
  mixBtn.disabled = isBusy || clips.length < 2;

  if (clips.length < 2) {
    compatBanner.className = 'compat-box';
    compatBanner.innerHTML =
      'Add at least 2 videos (e.g., <strong>Intro</strong> + <strong>2-Hour Main</strong> + <strong>Outro</strong>) to check compatibility.';
  } else if (compat?.canPacketCopy) {
    compatBanner.className = 'compat-box ok';
    compatBanner.innerHTML =
      '✅ <strong>All clips match!</strong> Ready for instant lossless packet copy (zero re-encoding, streams straight to disk).';
  } else if (compat) {
    compatBanner.className = 'compat-box warn';
    compatBanner.innerHTML =
      `⚠️ <strong>Format differences detected</strong> (Reference: <em>${compat.referenceName}</em>):<br>` +
      compat.reasons.map((r) => `• ${r}`).join('<br>') +
      '<br>Auto mode will use <strong>Hardware WebCodecs Re-encode</strong> to unify resolution/audio.';
  }

  if (clips.length === 0) {
    queueList.innerHTML =
      '<div class="empty-queue">Drag &amp; drop videos anywhere in this box<br />Ideal for adding an <strong>Intro</strong> and <strong>Outro</strong> to a <strong>2-hour main video</strong>.</div>';
    return;
  }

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
      tags += '<span class="role-tag role-intro">Intro</span>';
    }
    if (i === refIdx && clips.length > 1) {
      tags += '<span class="role-tag role-main">Main / Ref</span>';
    }
    if (clips.length >= 3 && i === clips.length - 1 && i !== refIdx) {
      tags += '<span class="role-tag role-outro">Outro</span>';
    }
    if (mismatched.has(i)) {
      tags += '<span class="role-tag role-diff">Format Differs</span>';
    }

    const audioTxt = c.hasAudio ? `${c.audioCodec ?? 'audio'} ${c.sampleRate ?? ''}Hz` : 'No Audio';

    row.innerHTML = `
      <div class="drag-handle" title="Drag to reorder">
        <span>⋮⋮</span>
        <span class="order-num">#${i + 1}</span>
      </div>
      <div class="clip-info">
        <div class="clip-top">
          <span class="clip-name"></span>
          ${tags}
        </div>
        <div class="clip-meta">
          <span>⏱ ${fmtDuration(c.durationSec)}</span>
          <span>📐 ${c.width ?? '?'}×${c.height ?? '?'}</span>
          <span>🎞 ${c.videoCodec ?? '?'} @ ${c.fps ?? '?'} fps</span>
          <span>🔊 ${audioTxt}</span>
          <span>💾 ${fmtSize(c.sizeBytes)}</span>
        </div>
      </div>
      <div class="clip-actions">
        <button class="icon-btn up-btn" ${i === 0 || isBusy ? 'disabled' : ''} title="Move Up">↑</button>
        <button class="icon-btn down-btn" ${i === clips.length - 1 || isBusy ? 'disabled' : ''} title="Move Down">↓</button>
        <button class="icon-btn danger rm-btn" ${isBusy ? 'disabled' : ''} title="Remove">✕</button>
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
  const mode = mixModeSelect.value as MixMode;
  if (mode === 'auto') {
    modeDesc.textContent =
      'Uses instant packet-level copying when codecs & resolutions match, or hardware-accelerated WebCodecs re-encoding when clips differ.';
    reencodeOptions.style.display = compat && !compat.canPacketCopy ? 'block' : 'none';
  } else if (mode === 'copy') {
    modeDesc.textContent =
      'Forces instant packet copy with zero re-encoding. Fastest possible, requires matching codecs, resolutions, and audio specs.';
    reencodeOptions.style.display = 'none';
  } else {
    modeDesc.textContent =
      'Decodes and re-encodes every clip using hardware WebCodecs into a uniform output file.';
    reencodeOptions.style.display = 'block';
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
  renderQueue();
});

queueList.addEventListener('dragover', (e) => {
  if (dragStartIndex === null && e.dataTransfer?.types.includes('Files')) {
    e.preventDefault();
    queueList.classList.add('file-dragover');
  }
});

queueList.addEventListener('dragleave', () => {
  queueList.classList.remove('file-dragover');
});

queueList.addEventListener('drop', async (e) => {
  queueList.classList.remove('file-dragover');
  if (dragStartIndex !== null || isBusy) return;
  const dropped = Array.from(e.dataTransfer?.files ?? []);
  if (dropped.length) {
    e.preventDefault();
    await appendFiles(dropped, 'append');
  }
});

mixModeSelect.addEventListener('change', updateModeDescription);

function updateProgressUI(p: MixProgress): void {
  progressFill.style.width = `${p.percent.toFixed(1)}%`;
  jobPctLabel.textContent = `${p.percent.toFixed(1)}%`;
  jobStageLabel.textContent = p.stage;
  jobSpeedLabel.textContent = `Speed: ${p.speedMultiplier ? `${p.speedMultiplier.toFixed(1)}x` : '--'}`;
  jobTimeLabel.textContent = `Elapsed: ${p.elapsedSec.toFixed(1)}s`;
  jobBytesLabel.textContent = `Written: ${fmtSize(p.bytesWritten)}`;
  jobEtaLabel.textContent = `ETA: ${p.etaSec !== null ? fmtDuration(p.etaSec) : '--'}`;
}

mixBtn.addEventListener('click', async () => {
  if (clips.length < 2 || isBusy) return;

  const container = containerSelect.value as OutputContainer;
  const mode = mixModeSelect.value as MixMode;
  const targetResolution = targetResSelect.value as TargetResolution;

  const ref = clips[compat?.referenceIndex ?? 0];
  const baseName = ref.name.replace(/\.[^.]+$/, '');
  const suggestedFileName = `${baseName}_mixed.${container}`;

  let writableStream: FileSystemWritableFileStream | null = null;
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: suggestedFileName,
        types: [
          container === 'mkv'
            ? { description: 'Matroska Video', accept: { 'video/x-matroska': ['.mkv'] } }
            : { description: 'MP4 Video', accept: { 'video/mp4': ['.mp4'] } },
        ],
      });
      writableStream = await handle.createWritable();
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return; // User cancelled Save dialog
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
  jobStatusLabel.textContent = '⏳ Mixing...';
  jobError.style.display = 'none';
  downloadFallbackBtn.style.display = 'none';
  cancelBtn.style.display = 'inline-flex';
  cancelBtn.disabled = false;

  try {
    const result = await mixVideos({
      clips,
      mode,
      container,
      targetResolution,
      suggestedFileName,
      writableStream,
      signal: activeAbort.signal,
      onProgress: updateProgressUI,
    });

    cancelBtn.style.display = 'none';
    jobStatusLabel.textContent = `✅ Done (${result.usedMode === 'copy' ? 'Lossless Copy' : 'Re-encoded'} • ${fmtSize(result.bytesWritten)})`;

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
      jobStatusLabel.textContent = '🛑 Cancelled';
      jobStageLabel.textContent = 'Mixing cancelled.';
    } else {
      jobStatusLabel.textContent = '❌ Failed';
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

updateEnvironmentBadges();
updateModeDescription();
renderQueue();
