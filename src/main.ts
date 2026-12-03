import './styles.css';
import { detectGpuCapabilities } from './gpu';
import { mixVideos, normalizeClipToReference, type TelemetryPayload } from './mixer';
import { analyzeCompatibility, probeVideoFile as probeVideoHeaders } from './probe';
import { clearPinnedSlot, getPinnedSummary, loadPinnedSlot, savePinnedSlot, type PinnedSlot } from './storage';
import {
  clearLogs,
  exportLogsJson,
  getErrorCount,
  getLogs,
  getNetworkInfo,
  getSessionId,
  initGlobalErrorHandlers,
  logError,
  logEvent,
  serializeError,
  subscribeLogs,
  registerSensitiveName,
} from './telemetry';
import type {
  ClipMetadata,
  CompatibilityReport,
  GpuCapabilities,
  MixMode,
  MixProgress,
  OutputContainer,
  QualityPreset,
  TargetFps,
  TargetResolution,
} from './types';
import type { WorkerNormalizeMessage, WorkerOutboundMessage, WorkerStartMessage } from './worker';

/** Probe a file and remember its name so telemetry never sends it off-device. */
function probeVideoFile(
  file: File,
  id: string,
  fileHandle?: FileSystemFileHandle,
): ReturnType<typeof probeVideoHeaders> {
  registerSensitiveName(file.name);
  return probeVideoHeaders(file, id, fileHandle);
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escape user-controlled text (e.g. file names) before it goes into innerHTML. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface PendingInputFile {
  file: File;
  fileHandle?: FileSystemFileHandle;
}

let clips: ClipMetadata[] = [];
let compat: CompatibilityReport | null = null;
let gpuCaps: GpuCapabilities | null = null;
let pendingInsertMode: 'intro' | 'append' | 'outro' = 'append';
let dragStartIndex: number | null = null;
let activeAbort: AbortController | null = null;
let activeWorker: Worker | null = null;
let wakeLockSentinel: WakeLockSentinel | null = null;
let isBusy = false;
let fallbackDownloadUrl: string | null = null;
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;

let selectedMode: MixMode = 'auto';
let selectedContainer: OutputContainer = 'mp4';
let selectedResolution: TargetResolution = 'auto';
let selectedFps: TargetFps = 'match';
let selectedQuality: QualityPreset = 'high';
let fileDragDepth = 0;

const openTrimIds = new Set<string>();
let pinnedSummary: { intro: string | null; outro: string | null } = { intro: null, outro: null };

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
};

const fileInput = $<HTMLInputElement>('fileInput');
const queueList = $<HTMLDivElement>('queueList');
const pinnedBar = $<HTMLDivElement>('pinnedBar');
const pinnedPills = $<HTMLDivElement>('pinnedPills');
const applyPinnedBtn = $<HTMLButtonElement>('applyPinnedBtn');
const profileBar = $<HTMLDivElement>('profileBar');
const profilePills = $<HTMLDivElement>('profilePills');
const normalizeAllBtn = $<HTMLButtonElement>('normalizeAllBtn');
const addIntroBtn = $<HTMLButtonElement>('addIntroBtn');
const addVideosBtn = $<HTMLButtonElement>('addVideosBtn');
const addOutroBtn = $<HTMLButtonElement>('addOutroBtn');
const clearBtn = $<HTMLButtonElement>('clearBtn');
const mixBtn = $<HTMLButtonElement>('mixBtn');
const modeSegmented = $<HTMLDivElement>('modeSegmented');
const containerSegmented = $<HTMLDivElement>('containerSegmented');
const resSegmented = $<HTMLDivElement>('resSegmented');
const fpsSegmented = $<HTMLDivElement>('fpsSegmented');
const qualitySegmented = $<HTMLDivElement>('qualitySegmented');
const reencodeOptions = $<HTMLDivElement>('reencodeOptions');
const fpsOptions = $<HTMLDivElement>('fpsOptions');
const qualityOptions = $<HTMLDivElement>('qualityOptions');
const estimateRow = $<HTMLDivElement>('estimateRow');
const estimateVal = $<HTMLSpanElement>('estimateVal');
const modeDesc = $<HTMLParagraphElement>('modeDesc');
const compatBanner = $<HTMLDivElement>('compatBanner');
const progressBox = $<HTMLDivElement>('progressBox');
const progressFill = $<HTMLDivElement>('progressFill');
const jobStatusLabel = $<HTMLSpanElement>('jobStatusLabel');
const wakeBadge = $<HTMLSpanElement>('wakeBadge');
const jobPctLabel = $<HTMLSpanElement>('jobPctLabel');
const jobStageLabel = $<HTMLDivElement>('jobStageLabel');
const jobSpeedLabel = $<HTMLSpanElement>('jobSpeedLabel');
const jobTimeLabel = $<HTMLSpanElement>('jobTimeLabel');
const jobBytesLabel = $<HTMLSpanElement>('jobBytesLabel');
const jobEtaLabel = $<HTMLSpanElement>('jobEtaLabel');
const jobError = $<HTMLDivElement>('jobError');
const cancelBtn = $<HTMLButtonElement>('cancelBtn');
const downloadFallbackBtn = $<HTMLAnchorElement>('downloadFallbackBtn');
const gpuBadge = $<HTMLSpanElement>('gpuBadge');
const streamBadge = $<HTMLSpanElement>('streamBadge');
const netBadge = $<HTMLSpanElement>('netBadge');
const logsBtn = $<HTMLButtonElement>('logsBtn');
const logsErrCount = $<HTMLSpanElement>('logsErrCount');
const logsModal = $<HTMLDivElement>('logsModal');
const logsMetaLine = $<HTMLParagraphElement>('logsMetaLine');
const logsList = $<HTMLDivElement>('logsList');
const copyLogsBtn = $<HTMLButtonElement>('copyLogsBtn');
const downloadLogsBtn = $<HTMLButtonElement>('downloadLogsBtn');
const clearLogsBtn = $<HTMLButtonElement>('clearLogsBtn');
const closeLogsBtn = $<HTMLButtonElement>('closeLogsBtn');
const installAppBtn = $<HTMLButtonElement>('installAppBtn');
const themeToggleBtn = $<HTMLButtonElement>('themeToggleBtn');
const dropOverlay = $<HTMLDivElement>('dropOverlay');

const ICONS = {
  check:
    '<svg class="sf callout-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="m7 10.2 2 2 4-4.2"/></svg>',
  warn:
    '<svg class="sf callout-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.2 2.6 16.2h14.8L10 3.2Z"/><path d="M10 8v4M10 14v.2"/></svg>',
  info:
    '<svg class="sf callout-icon" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M10 9v4.5M10 6.5v.2"/></svg>',
  grip: '<svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><path d="M7 6h.1M7 10h.1M7 14h.1M13 6h.1M13 10h.1M13 14h.1"/></svg>',
  up: '<svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 12 10 7.5 14.5 12"/></svg>',
  down: '<svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 8 10 12.5 14.5 8"/></svg>',
  close: '<svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><path d="m6 6 8 8M14 6l-8 8"/></svg>',
  scissors:
    '<svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><circle cx="6" cy="6.5" r="2.2"/><circle cx="6" cy="13.5" r="2.2"/><path d="M8 7.5 16 14M8 12.5 16 6"/></svg>',
  pin: '<svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 3.5 16.5 7.5l-2 2-1.5-.5-3 3 .5 2.5-1.5 1.5-2.5-2.5-3 3-.5-.5 3-3L4.5 10.5l1.5-1.5 2.5.5 3-3-.5-1.5 1.5-1.5Z"/></svg>',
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

function fmtTimestampInput(sec: number): string {
  const clamped = Math.max(0, sec);
  const whole = Math.floor(clamped);
  const frac = clamped - whole;
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const base = [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
  return frac >= 0.05 ? `${base}.${Math.round(frac * 10)}` : base;
}

function parseTimestampInput(raw: string, fallback: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  const parts = trimmed.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return fallback;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return fallback;
}

function fmtSize(bytes: number): string {
  if (!bytes) return '0 MB';
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}

function clipTrimmedDuration(c: ClipMetadata): number {
  return Math.max(0, c.trimEnd - c.trimStart);
}

function isClipTrimmed(c: ClipMetadata): boolean {
  return c.trimStart > 0.05 || c.trimEnd < c.durationSec - 0.05;
}

function setStatusChip(el: HTMLElement, text: string, tone: 'ok' | 'warn'): void {
  el.className = `status-chip ${tone}`;
  const textNode = el.querySelector('.status-text');
  if (textNode) textNode.textContent = text;
}

function renderLogsUI(): void {
  const errCount = getErrorCount();
  logsErrCount.textContent = String(errCount);
  logsErrCount.style.display = errCount > 0 ? 'inline-flex' : 'none';

  if (logsModal.style.display === 'none') return;

  const net = getNetworkInfo();
  const netLabel = net
    ? `IP: ${net.ip}${net.city || net.country ? ` (${[net.city, net.country].filter(Boolean).join(', ')})` : ''}`
    : navigator.onLine
      ? 'Syncing IP with /api/log…'
      : 'Offline (local logs only)';
  logsMetaLine.textContent = `Session ${getSessionId()} · ${netLabel} · ${getLogs().length} events`;

  const entries = getLogs();
  logsList.innerHTML = '';

  if (entries.length === 0) {
    logsList.innerHTML = '<div class="empty-sub">No diagnostics recorded yet.</div>';
    return;
  }

  entries.forEach((entry) => {
    const card = document.createElement('div');
    card.className = `log-item ${entry.level === 'error' ? 'is-error' : ''}`;

    const top = document.createElement('div');
    top.className = 'log-item-top';

    const lvl = document.createElement('span');
    lvl.className = `log-lvl ${entry.level}`;
    lvl.textContent = entry.level;

    const evt = document.createElement('span');
    evt.className = 'log-evt';
    evt.textContent = entry.event;

    const sync = document.createElement('span');
    sync.className = 'log-sync';
    sync.textContent = entry.syncedToServer ? 'Synced' : 'Local';

    const tm = document.createElement('span');
    tm.className = 'log-time';
    tm.textContent = new Date(entry.clientTime).toLocaleTimeString();

    top.append(lvl, evt, sync, tm);
    card.appendChild(top);

    const detailLines: string[] = [];
    if (entry.timings) {
      detailLines.push(`timings: ${JSON.stringify(entry.timings)}`);
    }
    if (entry.context) {
      detailLines.push(`context: ${JSON.stringify(entry.context)}`);
    }
    if (entry.error) {
      detailLines.push(
        `error: ${entry.error.name}: ${entry.error.message}` +
          (entry.error.source ? ` [${entry.error.source}]` : '') +
          (entry.error.stack ? `\n${entry.error.stack}` : ''),
      );
    }

    if (detailLines.length > 0) {
      const pre = document.createElement('pre');
      pre.className = 'log-details';
      pre.textContent = detailLines.join('\n');
      card.appendChild(pre);
    }

    logsList.appendChild(card);
  });
}

logsBtn.addEventListener('click', () => {
  logsModal.style.display = 'flex';
  renderLogsUI();
});

closeLogsBtn.addEventListener('click', () => {
  logsModal.style.display = 'none';
});

logsModal.addEventListener('click', (e) => {
  if (e.target === logsModal) logsModal.style.display = 'none';
});

clearLogsBtn.addEventListener('click', () => {
  clearLogs();
  renderLogsUI();
});

copyLogsBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(exportLogsJson());
    copyLogsBtn.textContent = 'Copied';
    setTimeout(() => {
      copyLogsBtn.textContent = 'Copy JSON';
    }, 1500);
  } catch {
    alert('Clipboard access denied. Use Download instead.');
  }
});

downloadLogsBtn.addEventListener('click', () => {
  const blob = new Blob([exportLogsJson()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `clipjoin-logs-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

subscribeLogs(renderLogsUI);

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

  const gpuStart = performance.now();
  void detectGpuCapabilities().then((gpu) => {
    gpuCaps = gpu;
    const gpuProbeMs = Math.round(performance.now() - gpuStart);
    const codecs = gpu.supportedHardwareCodecs.map((c) => c.toUpperCase()).join('/');

    if (gpu.isHardwareLikely) {
      const label = gpu.adapterName ? `HW: ${gpu.adapterName}` : `HW ${codecs}`;
      setStatusChip(gpuBadge, label.length > 26 ? `${label.slice(0, 25)}…` : label, 'ok');
      gpuBadge.title =
        `GPU: ${gpu.adapterName ?? 'Detected'} | Hardware encode: ${codecs}` +
        (gpu.optimusHint
          ? ' (Dual-GPU Windows tip: click for steps to switch Chrome/Edge to NVIDIA NVENC)'
          : '');
    } else {
      setStatusChip(gpuBadge, 'CPU Encode', 'warn');
      gpuBadge.title =
        `GPU: ${gpu.adapterName ?? 'Unknown'} — WebCodecs hardware encode not reported; click for GPU setup tips.`;
    }

    gpuBadge.style.cursor = 'pointer';
    gpuBadge.onclick = () => {
      const base =
        `Active Browser GPU: ${gpu.adapterName ?? 'Unknown'}\n` +
        `Hardware Codecs (1080p): ${codecs || 'None reported (CPU fallback)'}`;
      const tip = gpu.optimusHint
        ? `\n\nUsing a laptop with NVIDIA?\nWindows forces browsers onto the integrated GPU by default (so WebCodecs uses Intel/AMD instead of NVIDIA NVENC).\n\nTo enable NVIDIA:\n1. Open Windows Settings → System → Display → Graphics\n2. Select Chrome or Edge → Options → "High performance" (NVIDIA GPU)\n3. Fully quit Chrome/Edge (Task Manager / chrome://restart) and reopen ClipJoin.`
        : '';
      alert(base + tip);
    };

    void logEvent({
      event: 'session_start',
      timings: { gpuProbeMs },
      context: {
        gpuAdapter: gpu.adapterName,
        gpuVendor: gpu.vendor,
        hwCodecs: gpu.supportedHardwareCodecs,
        hardwareReady: gpu.isHardwareLikely,
        diskStream: hasDiskStream,
        online: navigator.onLine,
        viewport: `${window.innerWidth}x${window.innerHeight}`,
        screen: `${window.screen.width}x${window.screen.height}`,
      },
    });
  });
}

async function acquireWakeLock(): Promise<void> {
  if (!('wakeLock' in navigator) || wakeLockSentinel) return;
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    wakeBadge.style.display = 'inline-flex';
    wakeLockSentinel.addEventListener('release', () => {
      wakeLockSentinel = null;
      wakeBadge.style.display = 'none';
    });
  } catch {
    wakeBadge.style.display = 'none';
  }
}

async function releaseWakeLock(): Promise<void> {
  if (!wakeLockSentinel) {
    wakeBadge.style.display = 'none';
    return;
  }
  try {
    await wakeLockSentinel.release();
  } catch {
    // Ignore if already released
  } finally {
    wakeLockSentinel = null;
    wakeBadge.style.display = 'none';
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && isBusy) {
    void acquireWakeLock();
  }
});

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

function setupSegmented<T extends string>(container: HTMLElement, onChange: (value: T) => void): void {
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
  [modeSegmented, containerSegmented, resSegmented, fpsSegmented, qualitySegmented].forEach((group) => {
    group.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => {
      b.disabled = disabled;
    });
  });
}

async function refreshPinnedBar(): Promise<void> {
  pinnedSummary = await getPinnedSummary();
  const hasAny = Boolean(pinnedSummary.intro || pinnedSummary.outro);
  pinnedBar.style.display = hasAny ? 'flex' : 'none';
  pinnedPills.innerHTML = '';

  (['intro', 'outro'] as const).forEach((slot) => {
    const name = pinnedSummary[slot];
    if (!name) return;
    const pill = document.createElement('span');
    pill.className = 'pinned-pill';

    const role = document.createElement('span');
    role.className = 'pinned-pill-role';
    role.textContent = slot === 'intro' ? 'Intro' : 'Outro';

    const nameEl = document.createElement('span');
    nameEl.className = 'pinned-pill-name';
    nameEl.textContent = name;
    nameEl.title = name;

    const clearOne = document.createElement('button');
    clearOne.type = 'button';
    clearOne.className = 'pinned-clear';
    clearOne.title = `Clear default ${slot}`;
    clearOne.setAttribute('aria-label', `Clear default ${slot}`);
    clearOne.textContent = '×';
    clearOne.disabled = isBusy;
    clearOne.addEventListener('click', async () => {
      if (isBusy) return;
      await clearPinnedSlot(slot);
      await refreshPinnedBar();
    });

    pill.append(role, nameEl, clearOne);
    pinnedPills.appendChild(pill);
  });

  applyPinnedBtn.disabled = isBusy || !hasAny;
}

async function pinClip(slot: PinnedSlot, clip: ClipMetadata): Promise<void> {
  try {
    await savePinnedSlot(slot, clip);
    await refreshPinnedBar();
    renderQueue();
  } catch (err) {
    void logError('pin_save_error', err, 'storage', { slot, fileName: clip.name });
    alert(err instanceof Error ? err.message : String(err));
  }
}

applyPinnedBtn.addEventListener('click', async () => {
  if (isBusy) return;
  const startMs = performance.now();
  try {
    const introLoaded = await loadPinnedSlot('intro');
    if (introLoaded) {
      const id = `pinned-intro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const clip = await probeVideoFile(introLoaded.file, id, introLoaded.fileHandle);
      clips = [clip, ...clips];
    }
    const outroLoaded = await loadPinnedSlot('outro');
    if (outroLoaded) {
      const id = `pinned-outro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const clip = await probeVideoFile(outroLoaded.file, id, outroLoaded.fileHandle);
      clips = [...clips, clip];
    }
    recomputeAndRender();
    void logEvent({
      event: 'apply_defaults',
      timings: { elapsedMs: Math.round(performance.now() - startMs) },
      context: { hasIntro: Boolean(introLoaded), hasOutro: Boolean(outroLoaded) },
    });
  } catch (err) {
    void logError('apply_defaults_error', err, 'storage');
    alert(`Could not load saved default: ${err instanceof Error ? err.message : String(err)}`);
  }
});

async function appendPendingFiles(items: PendingInputFile[], position: 'intro' | 'append' | 'outro'): Promise<void> {
  if (!items.length) return;
  const batchStart = performance.now();
  const probed: ClipMetadata[] = [];
  const failures: string[] = [];

  compatBanner.className = 'callout';
  compatBanner.innerHTML = `${ICONS.info}<div class="callout-body">Inspecting headers for ${items.length} file(s)…</div>`;

  for (const item of items) {
    const fileStart = performance.now();
    try {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const meta = await probeVideoFile(item.file, id, item.fileHandle);
      probed.push(meta);
    } catch (err) {
      failures.push(`${item.file.name}: ${err instanceof Error ? err.message : String(err)}`);
      void logError(
        'probe_error',
        err,
        'probeVideoFile',
        { fileName: item.file.name, fileSize: item.file.size },
        { probeMs: Math.round(performance.now() - fileStart) },
      );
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

  void logEvent({
    event: 'probe_batch',
    timings: {
      totalProbeMs: Math.round(performance.now() - batchStart),
      fileCount: items.length,
      probedCount: probed.length,
      failedCount: failures.length,
    },
    context: {
      position,
      clips: probed.map((c) => ({
        name: c.name,
        sizeBytes: c.sizeBytes,
        durationSec: c.durationSec,
        videoCodec: c.videoCodec,
        videoCodecString: c.videoCodecString,
        width: c.width,
        height: c.height,
        fps: c.fps,
        hasAudio: c.hasAudio,
        audioCodec: c.audioCodec,
        audioCodecString: c.audioCodecString,
        sampleRate: c.sampleRate,
        channels: c.channels,
        canDecodeVideo: c.canDecodeVideo,
        canDecodeAudio: c.canDecodeAudio,
      })),
      canPacketCopy: compat?.canPacketCopy ?? null,
      referenceName: compat?.referenceName ?? null,
      mismatchedIndices: compat?.mismatchedIndices ?? [],
      clipDiffs: compat?.clipDiffs ?? {},
      reasons: compat?.reasons ?? [],
      profiles: (compat?.profiles ?? []).map((p) => ({
        label: p.label,
        clipCount: p.clipCount,
        totalDurationSec: Number(p.totalDurationSec.toFixed(2)),
        isDominant: p.isDominant,
        matchesDominantSpsPps: p.matchesDominantSpsPps,
      })),
    },
  });
}

function handleMixerTelemetry(payload: TelemetryPayload): void {
  void logEvent({
    event: payload.event,
    level: payload.level,
    timings: payload.timings,
    context: payload.context,
    error: payload.error !== undefined ? serializeError(payload.error, 'mixer') : undefined,
  });
}

function handleWorkerOutboundTelemetry(msg: Extract<WorkerOutboundMessage, { type: 'telemetry' }>): void {
  void logEvent({
    event: msg.event,
    level: msg.level,
    timings: msg.timings,
    context: msg.context,
    error: msg.error,
  });
}

function estimateOutputBytes(): { bytes: number; label: string } {
  const willReencode =
    selectedMode === 'reencode' || (selectedMode === 'auto' && Boolean(compat && !compat.canPacketCopy));

  if (!willReencode) {
    const bytes = clips.reduce((acc, c) => {
      const ratio = c.durationSec > 0 ? clipTrimmedDuration(c) / c.durationSec : 1;
      return acc + c.sizeBytes * Math.min(1, Math.max(0, ratio));
    }, 0);
    return { bytes, label: `~${fmtSize(bytes)} (Lossless)` };
  }

  const refHeight =
    selectedResolution === '4k'
      ? 2160
      : selectedResolution === '1080p'
        ? 1080
        : selectedResolution === '720p'
          ? 720
          : (clips[compat?.referenceIndex ?? 0]?.height ?? 1080);

  const tier = refHeight >= 1800 ? '4k' : refHeight >= 900 ? '1080p' : '720p';
  const mbpsTable: Record<'4k' | '1080p' | '720p', Record<QualityPreset, number>> = {
    '4k': { compact: 12, balanced: 20, high: 35 },
    '1080p': { compact: 3.5, balanced: 6, high: 10 },
    '720p': { compact: 2, balanced: 3.5, high: 5.5 },
  };

  const totalDur = clips.reduce((acc, c) => acc + clipTrimmedDuration(c), 0);
  const audioMbps = clips.some((c) => c.hasAudio) ? 0.16 : 0;
  const totalMbps = mbpsTable[tier][selectedQuality] + audioMbps;
  const bytes = totalDur * totalMbps * 125_000;
  const qualityName = selectedQuality.charAt(0).toUpperCase() + selectedQuality.slice(1);
  return { bytes, label: `~${fmtSize(bytes)} (${qualityName})` };
}

function updateEstimateUI(): void {
  if (clips.length < 2) {
    estimateRow.style.display = 'none';
    return;
  }
  estimateRow.style.display = 'flex';
  estimateVal.textContent = estimateOutputBytes().label;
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
  const removed = clips[index];
  if (removed) openTrimIds.delete(removed.id);
  clips = clips.filter((_, i) => i !== index);
  recomputeAndRender();
}

function renderProfileBar(): void {
  if (!compat || clips.length === 0 || compat.profiles.length === 0) {
    profileBar.style.display = 'none';
    return;
  }

  profileBar.style.display = 'flex';
  profilePills.innerHTML = '';

  compat.profiles.forEach((p, idx) => {
    const pill = document.createElement('span');
    pill.className = `profile-pill ${p.isDominant ? 'is-dominant' : ''}`;

    const tag = document.createElement('span');
    tag.className = 'profile-pill-tag';
    tag.textContent = p.isDominant ? 'Main Profile' : `Profile ${idx + 1}`;

    const txt = document.createElement('span');
    txt.textContent = p.label;

    const meta = document.createElement('span');
    meta.className = 'profile-pill-meta';
    meta.textContent = `· ${p.clipCount} clip${p.clipCount > 1 ? 's' : ''} (${fmtDuration(p.totalDurationSec)})`;

    pill.append(tag, txt, meta);
    profilePills.appendChild(pill);
  });

  const refClip = clips[compat.referenceIndex];
  const refNormKey = refClip ? buildNormTargetKey(refClip) : '';
  const nonOnlySpsIndices = compat.mismatchedIndices.filter((idx) => {
    const clip = clips[idx];
    if (clip && clip.normalizedTargetKey === refNormKey) return false;
    const diffs = compat?.clipDiffs[idx] ?? [];
    return diffs.some((d) => d !== 'SPS/PPS');
  });

  if (clips.length >= 2 && nonOnlySpsIndices.length > 0) {
    normalizeAllBtn.style.display = 'inline-flex';
    normalizeAllBtn.disabled = isBusy;
    normalizeAllBtn.textContent = `Convert ${nonOnlySpsIndices.length} Mismatched`;
  } else {
    normalizeAllBtn.style.display = 'none';
  }
}

function buildNormTargetKey(ref: ClipMetadata): string {
  return [
    ref.videoCodec ?? '?',
    ref.width ?? 0,
    ref.height ?? 0,
    ref.fps ? Math.round(ref.fps) : 0,
    ref.hasAudio ? `${ref.audioCodec ?? '?'}@${ref.sampleRate ?? 0}x${ref.channels ?? 0}` : 'silent',
  ].join('|');
}

function runNormalizeInWorker(clip: ClipMetadata, reference: ClipMetadata): Promise<File> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    activeWorker = worker;

    worker.addEventListener('message', (event: MessageEvent<WorkerOutboundMessage>) => {
      const msg = event.data;
      if (msg.type === 'progress') {
        updateProgressUI(msg.progress);
      } else if (msg.type === 'telemetry') {
        handleWorkerOutboundTelemetry(msg);
      } else if (msg.type === 'normalized') {
        const blob = new Blob([msg.buffer], { type: msg.mimeType });
        resolve(new File([blob], msg.fileName, { type: msg.mimeType }));
      } else if (msg.type === 'cancelled') {
        reject(new DOMException('Cancelled', 'AbortError'));
      } else if (msg.type === 'error') {
        reject(new Error(msg.message));
      }
    });

    worker.addEventListener('error', (err) => {
      reject(new Error(err.message || 'Normalization worker failed'));
    });

    const payload: WorkerNormalizeMessage = {
      type: 'normalize',
      clip,
      reference,
      container: selectedContainer,
      quality: selectedQuality,
    };

    try {
      worker.postMessage(payload);
    } catch (err) {
      reject(err);
    }
  });
}

async function normalizeClipsByIndices(indices: number[]): Promise<void> {
  if (isBusy || !compat || indices.length === 0) return;
  const reference = clips[compat.referenceIndex];
  if (!reference) return;

  const jobStart = performance.now();
  isBusy = true;
  renderQueue();
  await acquireWakeLock();

  progressBox.classList.add('active');
  jobStatusLabel.textContent = 'Normalizing Clips…';
  jobError.style.display = 'none';
  downloadFallbackBtn.style.display = 'none';
  cancelBtn.style.display = 'inline-flex';
  cancelBtn.disabled = false;

  try {
    for (const idx of indices) {
      const targetClip = clips[idx];
      if (!targetClip) continue;
      void logEvent({
        event: 'normalize_start',
        context: {
          clipName: targetClip.name,
          clipProfile: `${targetClip.videoCodecString ?? targetClip.videoCodec} ${targetClip.width}x${targetClip.height} @${targetClip.fps ?? '?'}fps`,
          referenceName: reference.name,
          referenceProfile: `${reference.videoCodecString ?? reference.videoCodec} ${reference.width}x${reference.height} @${reference.fps ?? '?'}fps`,
          diffTags: compat.clipDiffs[idx] ?? [],
          container: selectedContainer,
          quality: selectedQuality,
          gpu: gpuCaps?.adapterName ?? null,
        },
      });
      let normalizedFile: File;
      let usedWorker = true;
      try {
        normalizedFile = await runNormalizeInWorker(targetClip, reference);
      } catch (workerErr) {
        if (workerErr instanceof DOMException && workerErr.name === 'AbortError') {
          throw workerErr;
        }
        void logEvent({
          event: 'worker_fallback_warn',
          level: 'warn',
          error: serializeError(workerErr, 'normalizeWorker'),
          context: { clipName: targetClip.name, referenceName: reference.name },
        });
        usedWorker = false;
        activeWorker?.terminate();
        activeWorker = null;
        activeAbort = new AbortController();
        const blob = await normalizeClipToReference({
          clip: targetClip,
          reference,
          container: selectedContainer,
          quality: selectedQuality,
          signal: activeAbort.signal,
          onTelemetry: handleMixerTelemetry,
          onProgress: updateProgressUI,
        });
        const base = targetClip.name
          .replace(/\.[^.]+$/, '')
          .replace(/(_matched)+$/i, '');
        normalizedFile = new File([blob], `${base}_matched.${selectedContainer}`, {
          type: blob.type,
        });
      } finally {
        activeWorker?.terminate();
        activeWorker = null;
      }

      const freshClip = await probeVideoFile(normalizedFile, targetClip.id);
      freshClip.normalizedTargetKey = buildNormTargetKey(reference);
      clips[idx] = freshClip;

      void logEvent({
        event: 'normalize_clip_done',
        timings: { elapsedMs: Math.round(performance.now() - jobStart) },
        context: {
          clipName: targetClip.name,
          referenceName: reference.name,
          container: selectedContainer,
          quality: selectedQuality,
          usedWorker,
          outputSizeBytes: freshClip.sizeBytes,
          gpu: gpuCaps?.adapterName ?? null,
        },
      });
    }

    cancelBtn.style.display = 'none';
    jobStatusLabel.textContent = 'Clips Normalized';
    recomputeAndRender();

    if (compat && !compat.canPacketCopy) {
      const onlySpsDiffs = compat.mismatchedIndices.every((idx) =>
        (compat?.clipDiffs[idx] ?? []).every((d) => d === 'SPS/PPS'),
      );
      void logEvent({
        event: 'normalize_post_mismatch',
        level: 'warn',
        context: {
          onlySpsDiffs,
          reasons: compat.reasons,
          clipDiffs: compat.clipDiffs,
          container: selectedContainer,
        },
      });
      if (onlySpsDiffs) {
        jobStageLabel.textContent =
          'Resolution, FPS, and audio now match, but MP4 SPS/PPS headers still differ from the original encoder. Use Auto/Re-encode or MKV for export.';
      }
    }
  } catch (err) {
    cancelBtn.style.display = 'none';
    if (err instanceof DOMException && err.name === 'AbortError') {
      jobStatusLabel.textContent = 'Cancelled';
      jobStageLabel.textContent = 'Normalization was cancelled.';
      void logEvent({
        event: 'normalize_cancelled',
        level: 'warn',
        timings: { elapsedMs: Math.round(performance.now() - jobStart) },
      });
    } else {
      jobStatusLabel.textContent = 'Normalization Failed';
      jobError.style.display = 'block';
      jobError.textContent = err instanceof Error ? err.message : String(err);
      void logError(
        'normalize_error',
        err,
        'normalizeClipsByIndices',
        { count: indices.length, container: selectedContainer, quality: selectedQuality },
        { elapsedMs: Math.round(performance.now() - jobStart) },
      );
    }
  } finally {
    activeWorker?.terminate();
    activeWorker = null;
    activeAbort = null;
    isBusy = false;
    await releaseWakeLock();
    recomputeAndRender();
  }
}

normalizeAllBtn.addEventListener('click', () => {
  if (!compat) return;
  const refClip = clips[compat.referenceIndex];
  const refNormKey = refClip ? buildNormTargetKey(refClip) : '';
  const targets = compat.mismatchedIndices.filter((idx) => {
    const clip = clips[idx];
    if (clip && clip.normalizedTargetKey === refNormKey) return false;
    return (compat?.clipDiffs[idx] ?? []).some((d) => d !== 'SPS/PPS');
  });
  void normalizeClipsByIndices(targets);
});

function renderQueue(): void {
  const totalDur = clips.reduce((acc, c) => acc + clipTrimmedDuration(c), 0);
  const totalSize = clips.reduce((acc, c) => acc + c.sizeBytes, 0);

  $<HTMLSpanElement>('statCount').textContent = String(clips.length);
  $<HTMLSpanElement>('statDuration').textContent = fmtDuration(totalDur);
  $<HTMLSpanElement>('statSize').textContent = fmtSize(totalSize);

  clearBtn.disabled = isBusy || clips.length === 0;
  mixBtn.disabled = isBusy || clips.length < 2;
  addIntroBtn.disabled = isBusy;
  addVideosBtn.disabled = isBusy;
  addOutroBtn.disabled = isBusy;
  applyPinnedBtn.disabled = isBusy || (!pinnedSummary.intro && !pinnedSummary.outro);
  setSegmentedDisabled(isBusy);
  updateEstimateUI();
  renderProfileBar();

  if (clips.length < 2) {
    compatBanner.className = 'callout';
    compatBanner.innerHTML = `${ICONS.info}<div class="callout-body">Add at least two videos—such as an <strong>Intro</strong>, your <strong>Main</strong> video, and an <strong>Outro</strong>—to inspect compatibility.</div>`;
  } else if (compat?.canPacketCopy) {
    compatBanner.className = 'callout ok';
    compatBanner.innerHTML = `${ICONS.check}<div class="callout-body"><strong>All ${clips.length} clips match ${escapeHtml(compat.referenceName)}.</strong> Instant lossless packet copy is ready with zero re-encoding.</div>`;
  } else if (compat) {
    const matchingCount = clips.length - compat.mismatchedIndices.length;
    const details = compat.reasons.map((r) => `• ${escapeHtml(r)}`).join('<br>');
    compatBanner.className = 'callout warn';
    compatBanner.innerHTML = `${ICONS.warn}<div class="callout-body"><strong>${matchingCount} of ${clips.length} clips match dominant profile</strong> (<em>${escapeHtml(compat.referenceName)}</em>):<br>${details}<br>You can convert mismatched short clips to match settings, or export with hardware WebCodecs re-encoding.</div>`;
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

    const trimmed = isClipTrimmed(c);
    const trimmedDur = clipTrimmedDuration(c);
    const diffs = compat?.clipDiffs[i] ?? [];
    const refClip = refIdx >= 0 ? clips[refIdx] : undefined;
    const isAlreadyNormalized = Boolean(
      refClip && c.normalizedTargetKey && c.normalizedTargetKey === buildNormTargetKey(refClip),
    );
    const hasConvertibleDiff = !isAlreadyNormalized && diffs.some((d) => d !== 'SPS/PPS');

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
    if (trimmed) {
      tags += '<span class="tag tag-diff">Trimmed</span>';
    }
    if (isAlreadyNormalized && mismatched.has(i)) {
      tags += '<span class="tag tag-intro">Normalized</span>';
    } else if (mismatched.has(i)) {
      for (const d of diffs) {
        tags += `<span class="tag tag-diff">${d}</span>`;
      }
    }

    const audioTxt = c.hasAudio
      ? `${(c.audioCodec ?? 'audio').toUpperCase()} ${c.sampleRate ? `${Math.round(c.sampleRate / 100) / 10} kHz` : ''}`
      : 'Silent';
    const codecTxt = (c.videoCodec ?? '?').toUpperCase();
    const durSpec = trimmed
      ? `${fmtDuration(trimmedDur)} / ${fmtDuration(c.durationSec)}`
      : fmtDuration(c.durationSec);

    const canPinIntro = i === 0;
    const canPinOutro = i === clips.length - 1 && clips.length >= 2;
    const isPinnedIntro = canPinIntro && pinnedSummary.intro === c.name;
    const isPinnedOutro = canPinOutro && pinnedSummary.outro === c.name;

    const pinButtonHtml = canPinIntro
      ? `<button type="button" class="row-icon-btn pin-btn ${isPinnedIntro ? 'is-active' : ''}" ${isBusy ? 'disabled' : ''} title="Save as default Intro" aria-label="Save as default Intro">${ICONS.pin}</button>`
      : canPinOutro
        ? `<button type="button" class="row-icon-btn pin-btn ${isPinnedOutro ? 'is-active' : ''}" ${isBusy ? 'disabled' : ''} title="Save as default Outro" aria-label="Save as default Outro">${ICONS.pin}</button>`
        : '';

    const matchButtonHtml = hasConvertibleDiff
      ? `<button type="button" class="clip-match-btn" ${isBusy ? 'disabled' : ''} title="Convert this clip to match dominant video resolution, FPS, and audio">Match Main</button>`
      : '';

    const trimOpen = openTrimIds.has(c.id);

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
          <span>${durSpec}</span>
          <span>${c.width ?? '?'}×${c.height ?? '?'}</span>
          <span>${codecTxt}${c.fps ? ` · ${c.fps} fps` : ''}</span>
          <span>${audioTxt}</span>
          <span>${fmtSize(c.sizeBytes)}</span>
        </div>
      </div>
      <div class="row-controls">
        ${matchButtonHtml}
        ${pinButtonHtml}
        <button type="button" class="row-icon-btn trim-btn ${trimOpen || trimmed ? 'is-active' : ''}" ${isBusy ? 'disabled' : ''} title="Trim start / end" aria-label="Trim start and end">${ICONS.scissors}</button>
        <button type="button" class="row-icon-btn up-btn" ${i === 0 || isBusy ? 'disabled' : ''} title="Move up" aria-label="Move up">${ICONS.up}</button>
        <button type="button" class="row-icon-btn down-btn" ${i === clips.length - 1 || isBusy ? 'disabled' : ''} title="Move down" aria-label="Move down">${ICONS.down}</button>
        <button type="button" class="row-icon-btn remove rm-btn" ${isBusy ? 'disabled' : ''} title="Remove" aria-label="Remove">${ICONS.close}</button>
      </div>
    `;

    const nameEl = row.querySelector('.clip-name') as HTMLElement;
    nameEl.textContent = c.name;
    nameEl.title = c.name;

    row.querySelector('.clip-match-btn')?.addEventListener('click', () => {
      void normalizeClipsByIndices([i]);
    });

    if (canPinIntro) {
      row.querySelector('.pin-btn')?.addEventListener('click', () => {
        void pinClip('intro', c);
      });
    } else if (canPinOutro) {
      row.querySelector('.pin-btn')?.addEventListener('click', () => {
        void pinClip('outro', c);
      });
    }

    row.querySelector('.trim-btn')?.addEventListener('click', () => {
      if (isBusy) return;
      if (openTrimIds.has(c.id)) {
        openTrimIds.delete(c.id);
      } else {
        openTrimIds.add(c.id);
      }
      renderQueue();
    });

    row.querySelector('.up-btn')?.addEventListener('click', () => moveClip(i, -1));
    row.querySelector('.down-btn')?.addEventListener('click', () => moveClip(i, 1));
    row.querySelector('.rm-btn')?.addEventListener('click', () => removeClip(i));

    if (trimOpen) {
      const drawer = document.createElement('div');
      drawer.className = 'trim-drawer';
      drawer.innerHTML = `
        <label class="trim-field">
          <span>Start</span>
          <input type="text" class="trim-input trim-start-input" value="${fmtTimestampInput(c.trimStart)}" ${isBusy ? 'disabled' : ''} />
        </label>
        <label class="trim-field">
          <span>End</span>
          <input type="text" class="trim-input trim-end-input" value="${fmtTimestampInput(c.trimEnd)}" ${isBusy ? 'disabled' : ''} />
        </label>
        <span class="trim-summary">Keeping ${fmtDuration(trimmedDur)} of ${fmtDuration(c.durationSec)}</span>
        <button type="button" class="trim-reset-btn" ${isBusy || !trimmed ? 'disabled' : ''}>Reset</button>
      `;

      const startInput = drawer.querySelector('.trim-start-input') as HTMLInputElement;
      const endInput = drawer.querySelector('.trim-end-input') as HTMLInputElement;
      const resetBtn = drawer.querySelector('.trim-reset-btn') as HTMLButtonElement;

      const commitTrim = () => {
        const nextStart = Math.min(
          Math.max(0, parseTimestampInput(startInput.value, c.trimStart)),
          Math.max(0, c.durationSec - 0.1),
        );
        const nextEnd = Math.min(
          c.durationSec,
          Math.max(nextStart + 0.1, parseTimestampInput(endInput.value, c.trimEnd)),
        );
        c.trimStart = nextStart;
        c.trimEnd = nextEnd;
        recomputeAndRender();
      };

      [startInput, endInput].forEach((input) => {
        input.addEventListener('change', commitTrim);
        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            commitTrim();
          }
        });
      });

      resetBtn.addEventListener('click', () => {
        c.trimStart = 0;
        c.trimEnd = c.durationSec;
        recomputeAndRender();
      });

      row.appendChild(drawer);
    }

    queueList.appendChild(row);
  });
}

function updateModeDescription(): void {
  const showReencodeControls =
    selectedMode === 'reencode' || (selectedMode === 'auto' && Boolean(compat && !compat.canPacketCopy));

  if (selectedMode === 'auto') {
    modeDesc.textContent =
      'Performs instant lossless packet copy when clips match, or hardware WebCodecs re-encoding when formats differ.';
  } else if (selectedMode === 'copy') {
    modeDesc.textContent =
      'Zero re-encoding. Fastest possible merge; requires identical codecs, dimensions, FPS, and audio settings.';
  } else {
    modeDesc.textContent = 'Decodes and re-encodes every clip into a unified stream at the chosen resolution and FPS.';
  }

  reencodeOptions.style.display = showReencodeControls ? 'flex' : 'none';
  fpsOptions.style.display = showReencodeControls ? 'flex' : 'none';
  qualityOptions.style.display = showReencodeControls ? 'flex' : 'none';
  updateEstimateUI();
}

async function openPicker(position: 'intro' | 'append' | 'outro'): Promise<void> {
  if (isBusy) return;
  pendingInsertMode = position;

  if (typeof window.showOpenFilePicker === 'function') {
    try {
      const handles = await window.showOpenFilePicker({
        multiple: true,
        types: [
          {
            description: 'Video Files',
            accept: {
              'video/*': ['.mp4', '.mkv', '.mov', '.webm', '.m4v'],
            },
          },
        ],
      });
      const items: PendingInputFile[] = [];
      for (const fileHandle of handles) {
        items.push({ file: await fileHandle.getFile(), fileHandle });
      }
      await appendPendingFiles(items, position);
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
    }
  }

  fileInput.value = '';
  fileInput.click();
}

addIntroBtn.addEventListener('click', () => void openPicker('intro'));
addVideosBtn.addEventListener('click', () => void openPicker('append'));
addOutroBtn.addEventListener('click', () => void openPicker('outro'));

fileInput.addEventListener('change', async () => {
  const items = Array.from(fileInput.files ?? []).map((file) => ({ file }));
  await appendPendingFiles(items, pendingInsertMode);
});

clearBtn.addEventListener('click', () => {
  if (isBusy) return;
  clips = [];
  compat = null;
  openTrimIds.clear();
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
  const dropped = Array.from(e.dataTransfer?.files ?? []).map((file) => ({ file }));
  if (dropped.length) {
    e.preventDefault();
    await appendPendingFiles(dropped, 'append');
  }
});

let lastTrackedProgress: MixProgress | null = null;

function updateProgressUI(p: MixProgress): void {
  lastTrackedProgress = p;
  progressFill.style.width = `${p.percent.toFixed(1)}%`;
  jobPctLabel.textContent = `${p.percent.toFixed(1)}%`;
  jobStageLabel.textContent = p.stage;
  jobSpeedLabel.textContent = p.speedMultiplier ? `${p.speedMultiplier.toFixed(1)}×` : '--';
  jobTimeLabel.textContent = `${p.elapsedSec.toFixed(1)}s`;
  jobBytesLabel.textContent = fmtSize(p.bytesWritten);
  jobEtaLabel.textContent = p.etaSec !== null ? fmtDuration(p.etaSec) : '--';
}

function finishSuccessUI(usedMode: 'copy' | 'reencode', fileName: string, blob?: Blob): void {
  cancelBtn.style.display = 'none';
  jobStatusLabel.textContent = `Completed · ${usedMode === 'copy' ? 'Lossless' : 'Re-encoded'}`;

  if (blob) {
    fallbackDownloadUrl = URL.createObjectURL(blob);
    downloadFallbackBtn.href = fallbackDownloadUrl;
    downloadFallbackBtn.download = fileName;
    downloadFallbackBtn.style.display = 'inline-flex';
    downloadFallbackBtn.click();
  }
}

function runMixInWorker(
  saveHandle: FileSystemFileHandle | null,
  suggestedFileName: string,
  onWorkerActive: () => void,
): Promise<{ usedMode: 'copy' | 'reencode'; fileName: string; bytesWritten: number; elapsedSec: number; streamedToDisk: boolean; blob?: Blob }> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    activeWorker = worker;

    worker.addEventListener('message', (event: MessageEvent<WorkerOutboundMessage>) => {
      const msg = event.data;
      if (msg.type === 'progress') {
        if (msg.progress.percent > 0) onWorkerActive();
        updateProgressUI(msg.progress);
      } else if (msg.type === 'telemetry') {
        if (msg.event === 'encode_config_selected' || msg.event === 'packet_copy_start') {
          onWorkerActive();
        }
        handleWorkerOutboundTelemetry(msg);
      } else if (msg.type === 'done') {
        const blob = msg.buffer ? new Blob([msg.buffer], { type: msg.mimeType ?? 'video/mp4' }) : undefined;
        resolve({
          usedMode: msg.usedMode,
          fileName: msg.fileName,
          bytesWritten: msg.bytesWritten,
          elapsedSec: msg.elapsedSec,
          streamedToDisk: msg.streamedToDisk,
          blob,
        });
      } else if (msg.type === 'cancelled') {
        reject(new DOMException('Cancelled', 'AbortError'));
      } else if (msg.type === 'error') {
        reject(new Error(msg.message));
      }
    });

    worker.addEventListener('error', (err) => {
      reject(new Error(err.message || 'Worker execution failed'));
    });

    const payload: WorkerStartMessage = {
      type: 'start',
      clips,
      mode: selectedMode,
      container: selectedContainer,
      targetResolution: selectedResolution,
      targetFps: selectedFps,
      quality: selectedQuality,
      suggestedFileName,
      saveHandle,
    };

    try {
      worker.postMessage(payload);
    } catch (err) {
      reject(err);
    }
  });
}

mixBtn.addEventListener('click', async () => {
  if (clips.length < 2 || isBusy) return;

  const ref = clips[compat?.referenceIndex ?? 0];
  const baseName = ref.name.replace(/\.[^.]+$/, '');
  const suggestedFileName = `${baseName}_mixed.${selectedContainer}`;

  let saveHandle: FileSystemFileHandle | null = null;
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      saveHandle = await window.showSaveFilePicker({
        suggestedName: suggestedFileName,
        types: [
          selectedContainer === 'mkv'
            ? { description: 'Matroska Video', accept: { 'video/x-matroska': ['.mkv'] } }
            : { description: 'MP4 Video', accept: { 'video/mp4': ['.mp4'] } },
        ],
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      void logError('save_picker_error', err, 'showSaveFilePicker');
      throw err;
    }
  }

  if (fallbackDownloadUrl) {
    URL.revokeObjectURL(fallbackDownloadUrl);
    fallbackDownloadUrl = null;
  }

  const jobStart = performance.now();
  const totalInputDur = clips.reduce((acc, c) => acc + clipTrimmedDuration(c), 0);
  lastTrackedProgress = null;
  isBusy = true;
  renderQueue();
  await acquireWakeLock();

  progressBox.classList.add('active');
  jobStatusLabel.textContent = 'Mixing…';
  jobError.style.display = 'none';
  downloadFallbackBtn.style.display = 'none';
  cancelBtn.style.display = 'inline-flex';
  cancelBtn.disabled = false;

  void logEvent({
    event: 'mix_start',
    context: {
      mode: selectedMode,
      container: selectedContainer,
      resolution: selectedResolution,
      fps: selectedFps,
      quality: selectedQuality,
      clipCount: clips.length,
      canPacketCopy: compat?.canPacketCopy ?? null,
      mismatchedCount: compat?.mismatchedIndices.length ?? 0,
      hasSaveHandle: Boolean(saveHandle),
      gpu: gpuCaps?.adapterName ?? null,
    },
  });

  try {
    let usedMode: 'copy' | 'reencode';
    let fileName: string;
    let bytesWritten: number;
    let elapsedSec: number;
    let streamedToDisk: boolean;
    let usedWorker = true;
    let workerStartedWork = false;
    let blob: Blob | undefined;

    try {
      const workerResult = await runMixInWorker(saveHandle, suggestedFileName, () => {
        workerStartedWork = true;
      });
      ({ usedMode, fileName, bytesWritten, elapsedSec, streamedToDisk, blob } = workerResult);
    } catch (workerErr) {
      if (workerErr instanceof DOMException && workerErr.name === 'AbortError') {
        throw workerErr;
      }
      if (workerStartedWork) {
        throw workerErr;
      }
      void logEvent({
        event: 'worker_fallback_warn',
        level: 'warn',
        error: serializeError(workerErr, 'mixWorker'),
        context: { mode: selectedMode, container: selectedContainer, hasSaveHandle: Boolean(saveHandle) },
      });
      usedWorker = false;
      activeWorker?.terminate();
      activeWorker = null;
      activeAbort = new AbortController();
      const writableStream = saveHandle ? await saveHandle.createWritable() : null;
      const result = await mixVideos({
        clips,
        mode: selectedMode,
        container: selectedContainer,
        targetResolution: selectedResolution,
        targetFps: selectedFps,
        quality: selectedQuality,
        suggestedFileName,
        writableStream,
        signal: activeAbort.signal,
        onTelemetry: handleMixerTelemetry,
        onProgress: updateProgressUI,
      });
      usedMode = result.usedMode;
      fileName = result.fileName;
      bytesWritten = result.bytesWritten;
      elapsedSec = result.elapsedSec;
      streamedToDisk = result.streamedToDisk;
      blob = result.blob;
    }

    finishSuccessUI(usedMode, fileName, blob);
    void logEvent({
      event: 'mix_done',
      timings: {
        totalWallMs: Math.round(performance.now() - jobStart),
        elapsedSec: Number(elapsedSec.toFixed(2)),
        speedMultiplier:
          elapsedSec > 0 ? Number((totalInputDur / elapsedSec).toFixed(2)) : null,
        bytesWritten,
      },
      context: {
        usedMode,
        usedWorker,
        streamedToDisk,
        container: selectedContainer,
        resolution: selectedResolution,
        fps: selectedFps,
        quality: selectedQuality,
        clipCount: clips.length,
        totalInputDurationSec: Number(totalInputDur.toFixed(2)),
        gpu: gpuCaps?.adapterName ?? null,
      },
    });
  } catch (err) {
    cancelBtn.style.display = 'none';
    const snapshot = lastTrackedProgress as MixProgress | null;
    if (err instanceof DOMException && err.name === 'AbortError') {
      jobStatusLabel.textContent = 'Cancelled';
      jobStageLabel.textContent = 'Mixing was cancelled.';
      void logEvent({
        event: 'mix_cancelled',
        level: 'warn',
        timings: {
          elapsedMs: Math.round(performance.now() - jobStart),
          percent: snapshot ? Number(snapshot.percent.toFixed(1)) : 0,
        },
        context: {
          phase: snapshot?.phase ?? 'unknown',
          clipCount: clips.length,
        },
      });
    } else {
      jobStatusLabel.textContent = 'Export Failed';
      jobError.style.display = 'block';
      jobError.textContent = err instanceof Error ? err.message : String(err);
      void logError(
        'mix_error',
        err,
        'mixVideos',
        {
          mode: selectedMode,
          container: selectedContainer,
          resolution: selectedResolution,
          fps: selectedFps,
          quality: selectedQuality,
          clipCount: clips.length,
          lastPhase: snapshot?.phase ?? null,
          lastStage: snapshot?.stage ?? null,
          gpu: gpuCaps?.adapterName ?? null,
        },
        {
          elapsedMs: Math.round(performance.now() - jobStart),
          percent: snapshot ? Number(snapshot.percent.toFixed(1)) : 0,
        },
      );
    }
  } finally {
    activeWorker?.terminate();
    activeWorker = null;
    activeAbort = null;
    isBusy = false;
    await releaseWakeLock();
    renderQueue();
  }
});

cancelBtn.addEventListener('click', () => {
  cancelBtn.disabled = true;
  if (activeWorker) {
    activeWorker.postMessage({ type: 'cancel' });
  }
  activeAbort?.abort();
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
  updateEstimateUI();
});
setupSegmented<TargetFps>(fpsSegmented, (val) => {
  selectedFps = val;
});
setupSegmented<QualityPreset>(qualitySegmented, (val) => {
  selectedQuality = val;
  updateEstimateUI();
});

initGlobalErrorHandlers();
initTheme();
updateEnvironmentBadges();
updateModeDescription();
renderQueue();
renderLogsUI();
void refreshPinnedBar();
