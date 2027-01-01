import './styles.css';
import { buildChapters, formatYouTubeChapters, youTubeChapterWarnings } from './chapters';
import {
  DEFAULT_CAPTION_MODEL,
  formatSrt,
  formatVtt,
  hasAnyMixCaptions,
  remapCaptionsForMix,
} from './captions';
import { generateClipCaptions, unloadCaptionWorker } from './captionClient';
import { mountCaptionEditor, triggerTextDownload, type CaptionJobState, type MountedCaptionEditor } from './ui/captionEditor';
import { losslessPartStarts } from './engine/keyframes';
import {
  applySessionTrim,
  describeSavedAgo,
  matchFilesToEntries,
  mergeRestored,
  resolveResumeLanding,
  sessionResumeDecision,
  summarizeSession,
  toSessionEntry,
  type SavedSession,
} from './session';
import { grabFrame, grabThumbnail, thumbnailFileName, type ThumbnailFormat } from './thumbnail';
import { createAudioPreviewController, type PlaybackState } from './ui/audioPreview';
import { createTrimTimeline, type TrimTimelineHandle } from './ui/trimTimeline';
import { buildBatchJobs, summarizeBatch, uniqueFileName, type BatchOutcome } from './batch';
import { inbandMismatch } from './engine/inband';
import { exactResolutionForTarget } from './engine/common';
import { classifyExportError, storageQuotaDecision } from './engine/exportErrors';
import {
  chooseMixPlan,
  clipsMatchExactSize,
  decodeBlockersForPlan,
  describeExportPlan,
  formatGainDb,
  hasCustomAudioGain,
  MAX_GAIN_DB,
  MIN_GAIN_DB,
  preflightMix,
  type PlanOptions,
} from './engine/preflight';
import { mixVideos, normalizeClipToReference, type TelemetryPayload } from './mixer';
import {
  audioOnlyChannels,
  chooseAudioOnlySpec,
  mp3DownmixesSurround,
  estimateAudioOnlyBytes,
  hasAnyAudio,
  isAudioFileName,
  withAudioExtension,
} from './engine/audioOnly';
import { analyzeCompatibility, probeVideoFile as probeVideoHeaders } from './probe';
import {
  FALLBACK_DOWNLOAD_MB,
  FALLBACK_MAX_INPUT_BYTES,
  chooseConvertMode,
  convertBlockedMessage,
  convertWithFfmpeg,
  deleteOpfsConversion,
  hasOpfsSupport,
  isUnsupportedFormatError,
  planConvertPath,
  type FfmpegConvertMode,
} from './engine/ffmpegFallback';
import {
  audioFixBadgeLabel,
  friendlyAudioCodecName,
  needsAudioFix,
  needsDecodeFix,
} from './engine/codecHelp';
import { applyNamingTemplate, loadProfiles, saveProfiles, type ProfileState } from './profiles';
import {
  clearPinnedSlot,
  clearProfile,
  DEFAULT_PROFILE,
  fileFromHandle,
  getPinnedSummary,
  loadPinnedSlot,
  loadQueueSession,
  PinSaveError,
  saveQueueSession,
  savePinnedSlot,
  type PinnedSlot,
} from './storage';
import {
  initGlobalErrorHandlers,
  logError,
  logEvent,
  serializeError,
  registerSensitiveName,
  setErrorReportContextProvider,
} from './telemetry';
import type {
  ClipMetadata,
  CompatibilityReport,
  GpuCapabilities,
  MixMode,
  MixProgress,
  MixSegment,
  OutputContainer,
  QualityPreset,
  TargetFps,
  TargetResolution,
  UsedMode,
} from './types';
import type { WorkerNormalizeMessage, WorkerOutboundMessage, WorkerStartMessage } from './worker';
import {
  $,
  addIntroBtn,
  addOutroBtn,
  addVideosBtn,
  applyPinnedBtn,
  cancelBtn,
  clearBtn,
  compatBanner,
  containerSegmented,
  outputKindSegmented,
  outputKindHint,
  audioFormatSegmented,
  estimateLabel,
  downloadFallbackBtn,
  dropOverlay,
  estimateRow,
  estimateVal,
  fileInput,
  fpsOptions,
  fpsSegmented,
  jobBytesLabel,
  jobError,
  jobEtaLabel,
  jobPctLabel,
  jobSpeedLabel,
  jobStageLabel,
  jobStatusLabel,
  jobTimeLabel,
  mixBtn,
  modeDesc,
  modeSegmented,
  normalizeAllBtn,
  pinnedBar,
  pinnedPills,
  profileBar,
  profilePills,
  progressBox,
  progressCloseBtn,
  progressFill,
  qualityOptions,
  qualitySegmented,
  queueList,
  reencodeOptions,
  resSegmented,
  chaptersBox,
  chaptersText,
  chaptersWarn,
  copyChaptersBtn,
  subtitlesBox,
  subtitlesTitle,
  subtitlesMeta,
  downloadMergedSrtBtn,
  downloadMergedVttBtn,
  batchBtn,
  batchInput,
  fadeHint,
  fadeSegmented,
  restoreInput,
  matchLoudnessHint,
  matchLoudnessInput,
  inbandHeadersHint,
  inbandHeadersInput,
  embedCaptionsHint,
  embedCaptionsInput,
  planBadge,
  planDetail,
  planLabel,
  cancelProfileBtn,
  deleteProfileBtn,
  namePreview,
  nameTemplateInput,
  newProfileBtn,
  newProfileForm,
  newProfileName,
  pinnedEmpty,
  profileSelect,
  saveProfileBtn,
  uiModeSegmented,
  advancedPrompt,
  advancedPromptStayBtn,
  advancedPromptContinueBtn,
  advancedPromptDontAsk,
  successSheet,
  successTitle,
  successFile,
  successMessage,
  successKeepBtn,
  successNewBtn,
  successSaveAgainBtn,
  successExtras,
  successCopyChaptersBtn,
  successChaptersWarn,
  successChaptersDetails,
  successChaptersText,
  successChaptersFallback,
  successSubtitleActions,
  successDownloadSrtBtn,
  successDownloadVttBtn,
  successSubtitlesNote,
  easyAlertSlot,
  resumeGate,
  resumeKicker,
  resumeTitle,
  resumeMessage,
  resumeSummary,
  resumePills,
  resumeNames,
  resumeActions,
  resumeBtn,
  resumeBtnHint,
  newProjectBtn,
  resumeLocateActions,
  resumeLocateBtn,
  resumeSkipBtn,
  resumeLocateNewBtn,
  modeVideoBtn,
  modeAudioBtn,
  modeStartNote,
  formatAnnouncer,
  easyAddBtn,
  easyAddEditHint,
  easyAddGrid,
  easyEditHint,
  easyAddTotal,
  addBackBtn,
  addNextBtn,
  addNextHint,
  editBackBtn,
  editNextBtn,
  editNextHint,
  mergeBackBtn,
  easyOutputSwitch,
  easyOutputNote,
  easyAudioFormat,
  easyQuality,
  easyQualityNote,
  easyQualityOriginalName,
  easyQualityOriginalSize,
  easyQuality1080Size,
  easyPreviewStage,
  easyPreviewVideo,
  easyPreviewPoster,
  easyPreviewSegments,
  easyPreviewPlayBtn,
  easyPreviewRestartBtn,
  easyPreviewNote,
  easyPreviewTimeCurrent,
  easyPreviewTimeEnd,
  easyPreviewSeek,
  mixEstimate,
  easyFormatTitle,
  easyAddTitle,
  easyEditTitle,
  easyMergeTitle,
} from './ui/dom';
import {
  easyFormatDimensions,
  easyQualityDimensions,
  effectiveEasyQualityTier,
  guessEasyFormat,
  highestQualityTier,
  qualityTierLabel,
  resolveEasyFormat,
  resolveEasyQualityChoice,
  resolveExportConfig,
  resolveInitialUiMode,
  reorderTargetIndex,
  reorderVisualOrder,
  resolveAudioFormat,
  resolveOutputKind,
  resolveReorderLearned,
  resolveThumbnailEditLearned,
  shouldPromptAdvanced,
  shouldShowReorderHint,
  shouldShowThumbnailEditHint,
  someClipsBelowTier,
  sourceExceeds4k,
  type AdvancedExportState,
  type AudioFormat,
  type EasyFormat,
  type EasyQualityChoice,
  type EasyQualityTier,
  type OutputKind,
  type UiMode,
} from './ui/viewMode';
import { canEncodeVideoSize } from './gpu';
import { updateEnvironmentBadges } from './ui/environment';
import {
  clipTrimmedDuration,
  escapeHtml,
  fmtDuration,
  fmtSize,
  fmtTimestampInput,
  isClipTrimmed,
  parseTimestampInput,
  successSheetCopy,
  type ExportSaveKind,
} from './ui/format';
import { expandClipRanges, getRanges, setRanges, suggestNextRange } from './trimRanges';
import {
  buildPreviewSequence,
  previewElapsedAt,
  previewSegmentAtTime,
  previewSegmentProgress,
  previewTotalDuration,
  type PreviewSegment,
} from './previewSequence';
import { ICONS } from './ui/icons';
import { initInstallPrompt } from './ui/installPrompt';
import { initSilentOfflineUpdates } from './offline';
import { initLogsModal } from './ui/logsModal';
import { initTheme } from './ui/theme';
import { acquireWakeLock, initWakeLock, releaseWakeLock } from './ui/wakeLock';

/** Probe a file and remember its name so telemetry never sends it off-device. */
function probeVideoFile(
  file: File,
  id: string,
  fileHandle?: FileSystemFileHandle,
): ReturnType<typeof probeVideoHeaders> {
  registerSensitiveName(file.name);
  return probeVideoHeaders(file, id, fileHandle);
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
let isBusy = false;
let fallbackDownloadUrl: string | null = null;
/** One-tap recovery offered in the progress sheet after a failed export. */
let exportRetryAction: (() => void) | null = null;
/** Set by the decoder-failure retry; consumed by the next export. */
let nextExportDecoderAccel: 'no-preference' | 'prefer-software' = 'no-preference';
/** Set by the write-failure retry; next export downloads instead of picking a file. */
let forceBlobNextExport = false;

let selectedMode: MixMode = 'auto';
let selectedContainer: OutputContainer = 'mp4';
let selectedResolution: TargetResolution = 'auto';
let selectedFps: TargetFps = 'match';
let selectedQuality: QualityPreset = 'high';
let fileDragDepth = 0;

const UI_MODE_KEY = 'cj-ui-mode';
function readInitialUiMode(): UiMode {
  const isMobile = typeof window !== 'undefined' && window.matchMedia('(max-width: 920px)').matches;
  try {
    return resolveInitialUiMode(localStorage.getItem(UI_MODE_KEY), isMobile);
  } catch {
    return resolveInitialUiMode(null, isMobile);
  }
}

let currentUiMode: UiMode = readInitialUiMode();

/* ---- Easy wizard: Format -> Add -> Edit -> Merge (no stages, one job per screen) ---- */
type EasyScreen = 'format' | 'add' | 'edit' | 'merge';
let easyScreen: EasyScreen = 'format';
let focusedClipId: string | null = null;

/*
 * Thumbnail-edit teaching: until the user opens the focused editor once,
 * Easy shows a "Tap a video to trim it" hint and gently pulses the first
 * thumbnail. Opening the editor (any entry point) sets this forever.
 */
const THUMBNAIL_EDIT_LEARNED_KEY = 'cj-learned-thumbnail-edit';
let thumbnailEditLearned = (() => {
  try {
    return resolveThumbnailEditLearned(localStorage.getItem(THUMBNAIL_EDIT_LEARNED_KEY));
  } catch {
    return false;
  }
})();

function markThumbnailEditLearned(): void {
  if (thumbnailEditLearned) return;
  thumbnailEditLearned = true;
  try {
    localStorage.setItem(THUMBNAIL_EDIT_LEARNED_KEY, '1');
  } catch {
    // Storage unavailable: teaching simply returns next visit.
  }
}

/*
 * Reorder teaching: until the user reorders once (drag, arrows, or grip
 * arrow keys), the Edit screen shows a "Drag ⋮⋮ or use ↑ ↓ to reorder"
 * hint — sequenced after the thumbnail-edit hint so they never stack.
 */
const REORDER_LEARNED_KEY = 'cj-learned-reorder';
let reorderLearned = (() => {
  try {
    return resolveReorderLearned(localStorage.getItem(REORDER_LEARNED_KEY));
  } catch {
    return false;
  }
})();

function markReorderLearned(): void {
  if (reorderLearned) return;
  reorderLearned = true;
  try {
    localStorage.setItem(REORDER_LEARNED_KEY, '1');
  } catch {
    // Storage unavailable: teaching simply returns next visit.
  }
}
/** Pending auto-advance after tapping a format card (null = none). */
let formatAdvanceTimer: ReturnType<typeof setTimeout> | null = null;

/* ---- Saved project: Resume / New project ---- */
const SESSION_MARKER_KEY = 'cj-session-marker';
type SessionMarker = 'active' | 'busy' | 'hidden';
function readSessionMarker(): SessionMarker | null {
  try {
    const raw = localStorage.getItem(SESSION_MARKER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { state?: unknown };
    return parsed.state === 'active' || parsed.state === 'busy' || parsed.state === 'hidden'
      ? parsed.state
      : null;
  } catch {
    return null;
  }
}
/** Marker left by the previous visit; read once, before this visit writes its own. */
const previousSessionMarker = readSessionMarker();
/** Saving starts once the user has chosen Resume or New project. */
let sessionArmed = false;
let sessionCompletedAt: number | null = null;
let sessionInterrupted = false;
let resumeGateOpen = true;
let resumeGateState: 'checking' | 'choice' | 'restoring' | 'locate' = 'checking';
let pendingResumeSession: SavedSession | null = null;
let restoring: {
  session: SavedSession;
  slots: Array<ClipMetadata | null>;
  missing: number[];
  shown: Set<ClipMetadata>;
} | null = null;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

const EASY_FORMAT_KEY = 'cj-easy-format';
let selectedEasyFormat: EasyFormat = (() => {
  try {
    return resolveEasyFormat(localStorage.getItem(EASY_FORMAT_KEY));
  } catch {
    return resolveEasyFormat(null);
  }
})();

/**
 * Video vs audio-only output. Chosen at the end (Preview screen in Easy,
 * Export settings in Advanced) — the add/trim journey is the same either
 * way, and most people only decide once they see the finished sequence.
 */
const OUTPUT_KIND_KEY = 'cj-output-kind';
let selectedOutputKind: OutputKind = (() => {
  try {
    return resolveOutputKind(localStorage.getItem(OUTPUT_KIND_KEY));
  } catch {
    return resolveOutputKind(null);
  }
})();

function audioOnlySelected(): boolean {
  return selectedOutputKind === 'audio';
}

/**
 * Audio-only file format. MP3 by default — it plays everywhere, including
 * WhatsApp and old players; M4A is the smaller alternative. Remembered
 * across visits and saved with the project, like the output kind.
 */
const AUDIO_FORMAT_KEY = 'cj-audio-format';
let selectedAudioFormat: AudioFormat = (() => {
  try {
    return resolveAudioFormat(localStorage.getItem(AUDIO_FORMAT_KEY));
  } catch {
    return resolveAudioFormat(null);
  }
})();

function setAudioFormat(format: AudioFormat): void {
  if (isBusy || format === selectedAudioFormat) return;
  selectedAudioFormat = format;
  try {
    localStorage.setItem(AUDIO_FORMAT_KEY, format);
  } catch {
    // choice just isn't remembered
  }
  snapCache.clear();
  renderQueue();
  scheduleProjectSave();
}

/**
 * Smart shape default: until the user picks Portrait/Landscape themselves
 * in this project, the first video clip decides (tall -> Portrait). Any
 * manual switch sets this and stops the guessing. Reset for a new project;
 * a resumed project keeps its saved shape, so it counts as chosen.
 */
let formatManuallyChosen = false;

/**
 * Easy export quality: 1080 by default (smaller & faster). When the
 * highest-resolution source is above 1080-class, Preview offers original
 * quality (1440/4K) instead. Session-saved with the project, reset on a
 * new project; never leaks into Advanced's own resolution controls.
 */
let selectedEasyQuality: EasyQualityChoice = '1080';
/** Plain-language note when this device can't encode the original tier. */
let qualityCapabilityNote: string | null = null;
let qualityCheckToken = 0;

function highestSourceTier(): EasyQualityTier {
  return highestQualityTier(clips);
}

function effectiveQualityTier(choice: EasyQualityChoice = selectedEasyQuality): EasyQualityTier {
  return effectiveEasyQualityTier(choice, highestSourceTier());
}

function setEasyQuality(choice: EasyQualityChoice): void {
  if (isBusy || choice === selectedEasyQuality) return;
  selectedEasyQuality = choice;
  qualityCapabilityNote = null;
  snapCache.clear();
  renderQueue();
  scheduleProjectSave();
  if (choice !== 'original') return;
  // Original quality may need a 1440/4K encode this device can't do.
  // Packet-copy needs no encoder, so only check when a re-encode is planned;
  // if unsupported, fall back to 1080 with a plain note, never mid-export.
  const tier = effectiveQualityTier(choice);
  const dims = easyQualityDimensions(selectedEasyFormat, tier);
  const plan = compat
    ? describeExportPlan('auto', analyzeCompatibility(expandClipRanges(clips)), planOptions())
    : null;
  if (plan && plan.kind !== 'reencode') return;
  const token = ++qualityCheckToken;
  void canEncodeVideoSize(dims.width, dims.height).then((ok) => {
    if (ok || token !== qualityCheckToken || selectedEasyQuality !== 'original' || isBusy) return;
    selectedEasyQuality = '1080';
    qualityCapabilityNote = `This device can't make ${qualityTierLabel(tier)} — 1080 selected.`;
    snapCache.clear();
    renderQueue();
    scheduleProjectSave();
  });
}

/** Pure audio files (no picture track) — they can never become a video. */
function hasPureAudioClips(): boolean {
  return clips.some((c) => !c.width && !c.height);
}

function setOutputKind(kind: OutputKind): void {
  if (isBusy || kind === selectedOutputKind) return;
  selectedOutputKind = kind;
  try {
    localStorage.setItem(OUTPUT_KIND_KEY, kind);
  } catch {
    // choice just isn't remembered
  }
  snapCache.clear();
  renderQueue();
  scheduleProjectSave();
}

/**
 * Compact Portrait/Landscape switcher shown at the top of Add / Edit /
 * Preview and inside the focused editor header, so the shape can be
 * changed mid-flow without going back to the first screen.
 */
function formatSwitchHtml(): string {
  const side = (format: EasyFormat, label: string, ratio: string) => {
    const on = selectedEasyFormat === format;
    return `<button type="button" class="easy-format-switch-btn is-${format}${on ? ' is-selected' : ''}" data-easy-format="${format}" aria-pressed="${on}" aria-label="${label} ${ratio}" title="${label} ${ratio}" ${isBusy ? 'disabled' : ''}>
      <span class="format-shape-mini format-shape-mini-${format}" aria-hidden="true"></span>
      <span class="easy-format-switch-label">${label}</span>
      <span class="easy-format-switch-ratio">${ratio}</span>
    </button>`;
  };
  return `<div class="easy-format-switch" role="group" aria-label="Video shape">${side('portrait', 'Portrait', '9:16')}${side('landscape', 'Landscape', '16:9')}</div>`;
}

function activeExportConfig(
  qualityChoice: EasyQualityChoice = selectedEasyQuality,
): AdvancedExportState {
  return resolveExportConfig(
    currentUiMode,
    {
      mode: selectedMode,
      container: selectedContainer,
      targetResolution: selectedResolution,
      targetFps: selectedFps,
      quality: selectedQuality,
      matchLoudness: matchLoudnessInput.checked && selectedMode !== 'copy',
      fadeSec: selectedMode === 'copy' ? 0 : selectedFade,
      inbandHeaders: inbandHeadersInput.checked,
      embedCaptions: embedCaptionsInput.checked,
    },
    selectedEasyFormat,
    selectedOutputKind,
    effectiveQualityTier(qualityChoice),
    selectedAudioFormat,
  );
}

/** Exact output size promised by the active config, or undefined in Advanced. */
function activeExactResolution(): { width: number; height: number } | undefined {
  const cfg = activeExportConfig();
  if (!cfg.forceExactResolution || cfg.audioOnly) return undefined;
  return (
    exactResolutionForTarget(cfg.targetResolution) ??
    easyQualityDimensions(selectedEasyFormat, effectiveQualityTier())
  );
}

function setEasyScreen(screen: EasyScreen, focusHeading = true): void {
  if (screen !== 'merge') stopFinalPreview();
  easyScreen = screen;
  document.documentElement.dataset.easyScreen = screen;
  document.body.dataset.easyScreen = screen;
  if (screen !== 'edit') {
    focusedClipId = null;
    document.documentElement.dataset.easyFocus = '';
    document.body.dataset.easyFocus = '';
  }
  window.scrollTo({ top: 0 });
  if (focusHeading && currentUiMode === 'simple') {
    const title =
      screen === 'format'
        ? easyFormatTitle
        : screen === 'add'
          ? easyAddTitle
          : screen === 'edit'
            ? easyEditTitle
            : easyMergeTitle;
    title.focus({ preventScroll: true });
  }
  renderQueue();
  scheduleProjectSave();
}

/** Zoom into one video's editor (trim + audio + captions) on the Edit screen. */
function focusClip(clipId: string): void {
  if (isBusy) return;
  markThumbnailEditLearned();
  focusedClipId = clipId;
  openTrimIds.clear();
  openTrimIds.add(clipId);
  document.documentElement.dataset.easyFocus = '1';
  document.body.dataset.easyFocus = '1';
  renderQueue();
  // Start the editor at a stable scroll position; focusing Done must not
  // yank the page down to it (that read as the window "jumping").
  window.scrollTo({ top: 0 });
  clipRowEls.get(clipId)?.querySelector<HTMLButtonElement>('.easy-done-btn')?.focus({ preventScroll: true });
  scheduleProjectSave();
}

/** Done: zoom back out to the small thumbnails. */
function unfocusClip(): void {
  const id = focusedClipId;
  focusedClipId = null;
  if (id) {
    openTrimIds.delete(id);
    if (audioPreview.getState().clipId === id) audioPreview.stop();
  }
  document.documentElement.dataset.easyFocus = '';
  document.body.dataset.easyFocus = '';
  renderQueue();
  if (id) clipRowEls.get(id)?.querySelector<HTMLButtonElement>('.clip-thumb-btn')?.focus();
  scheduleProjectSave();
}

/*
 * The compatibility banner lives inside the sequence panel, which Easy hides
 * on some screens. In Easy it moves to the alert slot; in Advanced it returns
 * to its exact home. (The old restore banner is gone: Resume / New project is
 * a focused startup screen, never a banner.)
 */
const compatHome = { parent: compatBanner.parentElement, next: compatBanner.nextElementSibling };

function relocateBanners(mode: UiMode): void {
  if (mode === 'simple') {
    easyAlertSlot.appendChild(compatBanner);
  } else if (compatHome.parent) {
    compatHome.parent.insertBefore(compatBanner, compatHome.next);
  }
}

function applyUiMode(mode: UiMode, persist = false): void {
  const switching = mode !== currentUiMode;
  if (switching && formatAdvanceTimer !== null) {
    // A format tap's auto-advance must not fire after leaving Easy mode.
    clearTimeout(formatAdvanceTimer);
    formatAdvanceTimer = null;
  }
  currentUiMode = mode;
  document.documentElement.dataset.ui = mode;
  document.body.dataset.ui = mode;
  uiModeSegmented.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
    const on = btn.dataset.value === mode;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-checked', String(on));
  });
  const mixLabel = mixBtn.querySelector('.mix-label');
  if (mixLabel) {
    mixLabel.textContent =
      mode === 'simple'
        ? audioOnlySelected()
          ? 'Make audio'
          : 'Merge'
        : audioOnlySelected()
          ? 'Mix & Save Audio…'
          : 'Mix & Save Video…';
  }
  if (persist) {
    try {
      localStorage.setItem(UI_MODE_KEY, mode);
    } catch {
      // ignore storage errors
    }
  }
  relocateBanners(mode);
  if (mode === 'simple') {
    // Land somewhere sensible: busy -> Merge, enough videos -> Edit, else Format.
    const landing: EasyScreen = isBusy ? 'merge' : clips.length >= 1 ? 'edit' : 'format';
    if (switching || !document.documentElement.dataset.easyScreen) {
      easyScreen = landing;
    }
    document.documentElement.dataset.easyScreen = easyScreen;
    document.body.dataset.easyScreen = easyScreen;
  } else {
    stopFinalPreview();
    focusedClipId = null;
    document.documentElement.dataset.easyFocus = '';
    document.body.dataset.easyFocus = '';
  }
  snapCache.clear();
  updateModeDescription();
  renderQueue();
  if (switching) scheduleProjectSave();
}

const openTrimIds = new Set<string>();
const openTimelines = new Map<string, TrimTimelineHandle>();
const openCaptionEditors = new Map<string, MountedCaptionEditor>();
const clipRowEls = new Map<string, HTMLElement>();
let pinnedSummary: { intro: string | null; outro: string | null } = { intro: null, outro: null };

const CAPTION_MODEL_KEY = 'cj-caption-model';
let selectedCaptionModel = DEFAULT_CAPTION_MODEL;
try {
  const savedModel = localStorage.getItem(CAPTION_MODEL_KEY);
  if (savedModel) selectedCaptionModel = savedModel;
} catch {
  // storage unavailable
}
let activeCaptionJob: CaptionJobState | null = null;
let captionAbort: AbortController | null = null;
const captionErrors = new Map<string, string>();
let lastMergedCaptionsBase = 'captions';
let lastMergedCaptionsCues: ReturnType<typeof remapCaptionsForMix> = [];
/*
 * Extras from the last finished export (YouTube chapters / merged
 * subtitles). In Easy they are offered inside the success sheet — putting
 * them in the progress overlay trapped Android users there with no exit.
 * In Advanced they still show in the progress area as before.
 */
let lastExportChapters: { text: string; warnings: string[] } | null = null;
let lastExportSubtitles: { cueCount: number; embedded: boolean } | null = null;

function clearExportExtras(): void {
  lastExportChapters = null;
  lastExportSubtitles = null;
  lastMergedCaptionsCues = [];
}

function cancelCaptionJob(disposeWorker = false): void {
  activeCaptionJob = null;
  captionAbort?.abort();
  captionAbort = null;
  if (disposeWorker) unloadCaptionWorker();
}

function patchInlineCaptionProgress(clipId: string, percent: number, stage: string): void {
  const rowEl = clipRowEls.get(clipId);
  if (!rowEl) return;
  const metaSpans = rowEl.querySelectorAll<HTMLSpanElement>('.captions-progress-meta span');
  if (metaSpans.length >= 2) {
    metaSpans[0].textContent = stage;
    metaSpans[1].textContent = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
  }
  const fillEl = rowEl.querySelector<HTMLDivElement>('.captions-progress .progress-fill');
  if (fillEl) {
    fillEl.style.width = `${Math.max(2, Math.min(100, percent))}%`;
  }
}

async function startCaptionGeneration(clip: ClipMetadata): Promise<void> {
  if (isBusy || activeCaptionJob) return;
  openTrimIds.add(clip.id);
  captionErrors.delete(clip.id);
  captionAbort = new AbortController();
  activeCaptionJob = { clipId: clip.id, percent: 2, stage: 'Preparing audio track…' };
  markWorkStarted();
  renderQueue();

  try {
    const res = await generateClipCaptions(clip, {
      modelId: selectedCaptionModel,
      signal: captionAbort.signal,
      onProgress: (p) => {
        if (!activeCaptionJob || activeCaptionJob.clipId !== clip.id) return;
        activeCaptionJob = { clipId: clip.id, percent: p.percent, stage: p.stage, backend: p.backend };
        patchInlineCaptionProgress(clip.id, p.percent, p.stage);
      },
    });
    clip.captions = res.cues;
    activeCaptionJob = null;
    markWorkFinished();
    captionAbort = null;
    void logEvent({
      event: 'caption_generate_done',
      timings: { elapsedSec: Number(res.elapsedSec.toFixed(2)), cueCount: res.cues.length },
      context: { modelId: res.modelId, backend: res.backend, trimmed: isClipTrimmed(clip) },
    });
    recomputeAndRender();
  } catch (err) {
    activeCaptionJob = null;
    markWorkFinished();
    captionAbort = null;
    if (err instanceof DOMException && err.name === 'AbortError') {
      void logEvent({ event: 'caption_generate_cancelled', level: 'warn' });
      renderQueue();
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    captionErrors.set(clip.id, message);
    void logError('caption_generate_error', err, 'captionWorker', { modelId: selectedCaptionModel });
    renderQueue();
  }
}

function syncPlaybackUI(ps: PlaybackState): void {
  let attached = false;
  clipRowEls.forEach((rowEl, clipId) => {
    const isThis = ps.clipId === clipId;
    const playing = isThis && ps.status === 'playing';
    const playBtn = rowEl.querySelector<HTMLButtonElement>('.clip-play-btn');
    if (playBtn) {
      playBtn.classList.toggle('is-playing', playing);
      playBtn.innerHTML = playing ? ICONS.pause : ICONS.play;
      playBtn.title = playing ? 'Pause audio preview' : 'Preview clip audio with gain';
      playBtn.setAttribute('aria-label', playBtn.title);
    }
    const peakEl = rowEl.querySelector<HTMLElement>('.clip-clipping-badge');
    if (peakEl) {
      // Reserved slot + visibility: appearing must never reflow the audio row.
      peakEl.classList.toggle('is-visible', playing && ps.clipping);
    }
    const errMsg = isThis && ps.status === 'error' ? ps.errorMessage : null;
    rowEl.querySelectorAll<HTMLElement>('.clip-preview-err, .trim-preview-err').forEach((errEl) => {
      errEl.textContent = errMsg ?? '';
      errEl.classList.toggle('is-visible', Boolean(errMsg));
    });

    const loaded = isThis && (ps.status === 'playing' || ps.status === 'paused');
    const stage = rowEl.querySelector<HTMLElement>('.trim-preview-stage');
    if (stage) {
      if (loaded) {
        audioPreview.attachTo(stage);
        attached = true;
      }
      stage.classList.toggle('is-loaded', loaded);
    }
    const bigBtn = rowEl.querySelector<HTMLButtonElement>('.trim-preview-big');
    if (bigBtn) bigBtn.hidden = playing;
    const previewBtn = rowEl.querySelector<HTMLButtonElement>('.trim-preview-play');
    if (previewBtn) {
      previewBtn.innerHTML = playing ? ICONS.pause : ICONS.play;
      previewBtn.title = playing ? 'Pause preview' : 'Play preview';
      previewBtn.setAttribute('aria-label', previewBtn.title);
    }
  });
  if (!attached) audioPreview.attachTo(null);
}

function updatePreviewTime(rowEl: HTMLElement | undefined, clipId: string, timeSec: number): void {
  const clip = clips.find((c) => c.id === clipId);
  if (!rowEl || !clip) return;
  const timeEl = rowEl.querySelector<HTMLElement>('.trim-preview-time');
  if (timeEl) {
    timeEl.textContent = `${fmtTimestampInput(timeSec)} / ${fmtTimestampInput(clip.durationSec)}`;
  }
}

const audioPreview = createAudioPreviewController({
  onTimeUpdate: (clipId, timeSec) => {
    frameTimes.set(clipId, timeSec);
    openTimelines.get(clipId)?.setFrameTime(timeSec);
    openCaptionEditors.get(clipId)?.highlightTime(timeSec);
    const rowEl = clipRowEls.get(clipId);
    updatePreviewTime(rowEl, clipId, timeSec);
    const frameInput = rowEl?.querySelector<HTMLInputElement>('.trim-frame-input');
    if (frameInput && document.activeElement !== frameInput) {
      frameInput.value = fmtTimestampInput(timeSec);
    }
  },
  onStateChange: syncPlaybackUI,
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
  [uiModeSegmented, modeSegmented, containerSegmented, outputKindSegmented, audioFormatSegmented, resSegmented, fpsSegmented, qualitySegmented].forEach(
    (group) => {
      group.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => {
        b.disabled = disabled;
      });
    },
  );
}

let profileState: ProfileState = loadProfiles();

function activeProfile() {
  return profileState.profiles.find((p) => p.name === profileState.active) ?? profileState.profiles[0];
}

/** Output file name from the active profile's template and the current queue. */
function outputFileName(): string {
  const refIdx = compat?.referenceIndex ?? 0;
  const ref = clips[refIdx];
  const cfg = activeExportConfig();
  return applyNamingTemplate(
    activeProfile().template,
    {
      main: ref?.name ?? 'clipjoin',
      intro: clips.length >= 2 && refIdx !== 0 ? clips[0].name : null,
      outro: clips.length >= 2 && refIdx !== clips.length - 1 ? clips[clips.length - 1].name : null,
      profile: profileState.active,
      date: new Date(),
      clips: clips.length,
    },
    // Audio-only names carry the chosen format's extension; the export
    // flow swaps in .ogg if M4A's AAC encoder turns out to be missing.
    cfg.audioOnly ? (cfg.audioFormat ?? 'mp3') : cfg.container,
  );
}

function updateNamePreview(): void {
  namePreview.textContent = clips.length ? outputFileName() : '(add videos to preview)';
}

function renderProfileControls(): void {
  profileSelect.innerHTML = '';
  for (const p of profileState.profiles) {
    const opt = document.createElement('option');
    opt.value = p.name;
    opt.textContent = p.name;
    opt.selected = p.name === profileState.active;
    profileSelect.appendChild(opt);
  }
  profileSelect.disabled = isBusy;
  deleteProfileBtn.disabled = isBusy || profileState.active === DEFAULT_PROFILE;
  if (document.activeElement !== nameTemplateInput) nameTemplateInput.value = activeProfile().template;
  updateNamePreview();
}

profileSelect.addEventListener('change', () => {
  profileState.active = profileSelect.value;
  saveProfiles(profileState);
  void refreshPinnedBar().then(renderQueue);
});

newProfileBtn.addEventListener('click', () => {
  newProfileForm.style.display = 'inline-flex';
  newProfileName.value = '';
  newProfileName.focus();
});

cancelProfileBtn.addEventListener('click', () => {
  newProfileForm.style.display = 'none';
});

function addProfile(): void {
  const name = newProfileName.value.trim().slice(0, 40);
  if (!name) return;
  if (!profileState.profiles.some((p) => p.name === name)) {
    profileState.profiles.push({ name, template: activeProfile().template });
  }
  profileState.active = name;
  saveProfiles(profileState);
  newProfileForm.style.display = 'none';
  void refreshPinnedBar().then(renderQueue);
}

saveProfileBtn.addEventListener('click', addProfile);
newProfileName.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') addProfile();
  if (ev.key === 'Escape') newProfileForm.style.display = 'none';
});

deleteProfileBtn.addEventListener('click', async () => {
  const name = profileState.active;
  if (name === DEFAULT_PROFILE || isBusy) return;
  await clearProfile(name);
  profileState.profiles = profileState.profiles.filter((p) => p.name !== name);
  profileState.active = DEFAULT_PROFILE;
  saveProfiles(profileState);
  await refreshPinnedBar();
  renderQueue();
});

nameTemplateInput.addEventListener('input', () => {
  activeProfile().template = nameTemplateInput.value;
  saveProfiles(profileState);
  updateNamePreview();
});

async function refreshPinnedBar(): Promise<void> {
  pinnedSummary = await getPinnedSummary(profileState.active);
  const hasAny = Boolean(pinnedSummary.intro || pinnedSummary.outro);
  pinnedBar.style.display = 'flex';
  pinnedEmpty.style.display = hasAny ? 'none' : 'inline';
  pinnedPills.innerHTML = '';
  renderProfileControls();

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
      await clearPinnedSlot(slot, profileState.active);
      await refreshPinnedBar();
    });

    pill.append(role, nameEl, clearOne);
    pinnedPills.appendChild(pill);
  });

  applyPinnedBtn.disabled = isBusy || !hasAny;
}

async function pinClip(slot: PinnedSlot, clip: ClipMetadata): Promise<void> {
  try {
    await savePinnedSlot(slot, clip, profileState.active);
    await refreshPinnedBar();
    renderQueue();
  } catch (err) {
    void logError('pin_save_error', err, 'storage', {
      slot,
      reason: err instanceof PinSaveError ? err.reason : 'unknown',
      hasHandle: Boolean(clip.fileHandle),
      sizeBytes: clip.sizeBytes,
    });
    alert(
      err instanceof PinSaveError
        ? err.message
        : `Couldn't save this ${slot} for next time. Your clip is still in the queue — please try pinning it again.`,
    );
  }
}

applyPinnedBtn.addEventListener('click', async () => {
  if (isBusy) return;
  const startMs = performance.now();
  try {
    const added: ClipMetadata[] = [];
    const introLoaded = await loadPinnedSlot('intro', profileState.active);
    if (introLoaded) {
      const id = `pinned-intro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const clip = await probeVideoFile(introLoaded.file, id, introLoaded.fileHandle);
      added.push(clip);
      clips = [clip, ...clips];
    }
    const outroLoaded = await loadPinnedSlot('outro', profileState.active);
    if (outroLoaded) {
      const id = `pinned-outro-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const clip = await probeVideoFile(outroLoaded.file, id, outroLoaded.fileHandle);
      added.push(clip);
      clips = [...clips, clip];
    }
    recomputeAndRender();
    // A saved intro/outro can carry Dolby audio too; offer the same fix.
    await offerDecodeFixInQueue(added, 'add');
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

/**
 * Optional fallback for formats this browser cannot read: with the user's consent, convert
 * each file to MP4 with FFmpeg.wasm (downloaded on demand) and probe the result.
 * Files that are declined, cancelled or fail are added to `failures`.
 */
async function offerFfmpegFallback(
  files: PendingInputFile[],
  failures: string[],
): Promise<ClipMetadata[]> {
  // Unreadable containers need a full re-encode, whose output lives in
  // memory — over 2 GB that cannot run here (unlike the audio-fix path).
  const oversized = files.filter((f) => f.file.size > FALLBACK_MAX_INPUT_BYTES);
  for (const item of oversized) {
    failures.push(
      `${item.file.name}: ${convertBlockedMessage(item.file.name, 'full-too-large')}`,
    );
  }
  files = files.filter((f) => f.file.size <= FALLBACK_MAX_INPUT_BYTES);
  if (files.length === 0) return [];
  const names = files.map((f) => f.file.name).join('\n');
  const ok = confirm(
    `${files.length} file(s) use a format this browser cannot read:\n${names}\n\n` +
      `Convert to MP4 on this device with FFmpeg? The first use downloads about ${FALLBACK_DOWNLOAD_MB} MB ` +
      `(then works offline). Conversion is slower than joining and re-encodes the video.`,
  );
  const fail = (name: string, why: string) => failures.push(`${name}: ${why}`);
  if (!ok) {
    files.forEach((f) => fail(f.file.name, 'unsupported format (conversion declined)'));
    return [];
  }

  const abort = new AbortController();
  const converted: ClipMetadata[] = [];
  for (const [n, item] of files.entries()) {
    if (abort.signal.aborted) {
      fail(item.file.name, 'conversion cancelled');
      continue;
    }
    const label = `${n + 1}/${files.length}`;
    const render = (ratio: number | null, stage: string) => {
      const pct = ratio === null ? '' : ` ${Math.round(ratio * 100)}%`;
      compatBanner.className = 'callout easy-alert';
      compatBanner.innerHTML = `${ICONS.info}<div class="callout-body"><span class="ffmpeg-status"></span> <button type="button" class="ffmpeg-cancel">Cancel</button></div>`;
      compatBanner.querySelector('.ffmpeg-status')!.textContent = `${stage}${pct} (${label}) ${item.file.name}`;
      compatBanner.querySelector('.ffmpeg-cancel')!.addEventListener('click', () => abort.abort());
    };
    const started = performance.now();
    try {
      render(null, 'Preparing…');
      const file = await convertWithFfmpeg(item.file, { signal: abort.signal, onProgress: render });
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      converted.push(await probeVideoFile(file, id));
      void logEvent({
        event: 'ffmpeg_fallback_done',
        timings: { elapsedMs: Math.round(performance.now() - started), sourceBytes: item.file.size },
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        fail(item.file.name, 'conversion cancelled');
      } else {
        fail(item.file.name, err instanceof Error ? err.message : String(err));
        void logError('ffmpeg_fallback_error', err, 'convertWithFfmpeg', {
          fileName: item.file.name,
          fileSize: item.file.size,
        });
      }
    }
  }
  return converted;
}

/* ---- Decode fix: Dolby (ec-3/ac-3) and other undecodable streams ---- */

let decodeFixRunning = false;

type DecodeFixContext = 'add' | 'restore' | 'export' | 'manual' | 'captions';

interface DecodeFixOutcome {
  converted: number;
  declined: boolean;
  cancelled: boolean;
  failed: string[];
}

function decodeFixIssue(clip: ClipMetadata): string {
  if (needsAudioFix(clip)) {
    return `${clip.name} — ${friendlyAudioCodecName(clip.audioCodec, clip.audioCodecString)} audio`;
  }
  return `${clip.name} — video (${clip.videoCodecString ?? clip.videoCodec ?? 'unknown'})`;
}

/**
 * Convert one clip so this browser can decode it, preserving everything the
 * user already did to it: queue position (same id), trim ranges, volume,
 * captions. Audio-only problems with MP4-safe video copy the video packets
 * untouched and convert only the audio to AAC; anything else gets the full
 * H.264 convert. The converted file has no file handle, so the original
 * name/size are remembered for session resume to locate it again.
 */
async function convertClipForDecode(
  clip: ClipMetadata,
  abort: AbortController,
  render: (ratio: number | null, stage: string) => void,
): Promise<ClipMetadata> {
  const mode = chooseConvertMode(clip);
  let modeUsed: FfmpegConvertMode = mode;
  let retried = false;
  let opfsTempName: string | undefined;
  const started = performance.now();
  const file = await convertWithFfmpeg(clip.file, {
    signal: abort.signal,
    mode,
    videoCodec: clip.videoCodec,
    channels: clip.channels,
    durationSec: clip.durationSec,
    fps: clip.fps,
    onProgress: render,
    onTempFile: (name) => {
      opfsTempName = name;
    },
    onModeUsed: (used, wasRetry) => {
      modeUsed = used;
      retried = wasRetry;
    },
  });
  let fresh: ClipMetadata;
  try {
    fresh = await probeVideoFile(file, clip.id);
  } catch (err) {
    // The rebuilt file is unusable; don't leave its multi-GB temp behind.
    void deleteOpfsConversion(opfsTempName);
    throw err;
  }
  fresh.opfsTempName = opfsTempName;
  if (needsDecodeFix(fresh)) {
    void deleteOpfsConversion(opfsTempName);
    throw new Error(`The converted copy of ${clip.name} still cannot be decoded by this browser.`);
  }
  setRanges(fresh, getRanges(clip));
  fresh.audioGainDb = clip.audioGainDb;
  fresh.audioMuted = clip.audioMuted;
  fresh.captions = clip.captions?.map((c) => ({ ...c }));
  fresh.sourceName = clip.sourceName ?? clip.name;
  fresh.sourceSizeBytes = clip.sourceSizeBytes ?? clip.sizeBytes;
  fresh.fileHandle = undefined;
  void logEvent({
    event: 'ffmpeg_decode_fix_done',
    timings: { elapsedMs: Math.round(performance.now() - started), sourceBytes: clip.sizeBytes },
    context: {
      modeUsed,
      retried,
      largeFileStreamed: Boolean(opfsTempName),
      audioCodec: clip.audioCodecString ?? clip.audioCodec,
      videoCodec: clip.videoCodec,
      channels: clip.channels,
    },
  });
  return fresh;
}

/** Swap a converted clip into the queue, invalidating per-file caches. */
function swapQueueClip(oldClip: ClipMetadata, fresh: ClipMetadata): void {
  const idx = clips.findIndex((c) => c.id === oldClip.id);
  if (idx >= 0) clips[idx] = fresh;
  // A re-converted clip's previous on-disk copy is no longer referenced.
  if (oldClip.opfsTempName && oldClip.opfsTempName !== fresh.opfsTempName) {
    void deleteOpfsConversion(oldClip.opfsTempName);
  }
  snapCache.clear();
  captionErrors.delete(oldClip.id);
  if (audioPreview.getState().clipId === oldClip.id) audioPreview.stop();
  const staleUrl = finalPreview.urls.get(oldClip.id);
  if (staleUrl) {
    URL.revokeObjectURL(staleUrl);
    finalPreview.urls.delete(oldClip.id);
  }
  finalPreview.failedClipIds.delete(oldClip.id);
  finalPreview.signature = '';
  if (finalPreview.currentClipId === oldClip.id) stopFinalPreview();
}

/**
 * Offer (with consent) to convert clips this browser cannot decode — the
 * ec-3 case: probing succeeds, so the unreadable-container fallback never
 * fires, but preview/captions/re-encode would fail later. Declining keeps
 * the clip exactly as-is: lossless joining with matching clips still works.
 */
async function offerDecodeFix(
  targets: ClipMetadata[],
  opts: {
    context: DecodeFixContext;
    apply: (oldClip: ClipMetadata, fresh: ClipMetadata) => void;
    /**
     * Convert even though probing said the clips decode — the runtime
     * decoder-failure retry (issue #21), where hardware decoding died
     * mid-export despite a clean probe.
     */
    force?: boolean;
  },
): Promise<DecodeFixOutcome> {
  const outcome: DecodeFixOutcome = { converted: 0, declined: false, cancelled: false, failed: [] };
  const unique = [
    ...new Map(targets.filter((c) => opts.force || needsDecodeFix(c)).map((c) => [c.id, c])).values(),
  ];
  if (unique.length === 0 || decodeFixRunning || isBusy) return outcome;

  // Large files are welcome when only the audio needs fixing: the AAC track
  // is extracted and the untouched video stream-remuxed to disk. Only a
  // full re-encode (or a browser without OPFS) is blocked over 2 GB.
  const plans = unique.map((clip) => ({
    clip,
    plan: planConvertPath({
      mode: chooseConvertMode(clip),
      sizeBytes: clip.sizeBytes,
      durationSec: clip.durationSec,
      channels: clip.channels,
      opfsAvailable: hasOpfsSupport(),
    }),
  }));
  const convertible = plans.filter((p) => p.plan.path !== 'blocked').map((p) => p.clip);
  for (const { clip, plan } of plans) {
    if (plan.path === 'blocked') {
      outcome.failed.push(convertBlockedMessage(clip.name, plan.reason!, clip.channels));
    }
  }
  if (convertible.length === 0) return outcome;

  const audioOnly = convertible.every((c) => needsAudioFix(c) && c.canDecodeVideo);
  const issues = convertible.map(decodeFixIssue).join('\n');
  const lead = opts.force
    ? `This browser's decoder stopped while reading:\n${issues}`
    : opts.context === 'export'
      ? `To make this video, ClipJoin needs to decode:\n${issues}`
      : opts.context === 'captions'
        ? `Captions need to listen to audio this browser can't decode:\n${issues}`
        : `${convertible.length} video(s) use ${audioOnly ? 'audio' : 'a format'} this browser can't decode:\n${issues}`;
  const ok = confirm(
    `${lead}\n\n` +
      (audioOnly
        ? `Convert just the audio to AAC on this device? The video stays untouched — no quality loss. `
        : `Convert to MP4 (H.264 + AAC) on this device? `) +
      `The first use downloads about ${FALLBACK_DOWNLOAD_MB} MB (then works offline), and conversion takes a little while.\n\n` +
      `If you skip this, the video stays as-is: lossless joining with matching clips can still work, ` +
      `but preview sound, captions and re-encoding may not.`,
  );
  if (!ok) {
    outcome.declined = true;
    void logEvent({
      event: 'ffmpeg_decode_fix_declined',
      context: { context: opts.context, count: convertible.length },
    });
    return outcome;
  }

  decodeFixRunning = true;
  const abort = new AbortController();
  activeAbort = abort;
  stopFinalPreview();
  setBusyState(true);
  renderQueue();
  try {
    for (const [n, clip] of convertible.entries()) {
      if (abort.signal.aborted) {
        outcome.cancelled = true;
        break;
      }
      const label = `${n + 1}/${convertible.length}`;
      const render = (ratio: number | null, stage: string) => {
        const pct = ratio === null ? '' : ` ${Math.round(ratio * 100)}%`;
        compatBanner.className = 'callout easy-alert';
        compatBanner.innerHTML = `${ICONS.info}<div class="callout-body"><span class="ffmpeg-status"></span> <button type="button" class="ffmpeg-cancel">Cancel</button></div>`;
        compatBanner.querySelector('.ffmpeg-status')!.textContent =
          `${stage}${pct} (${label}) ${clip.name}`;
        compatBanner
          .querySelector('.ffmpeg-cancel')!
          .addEventListener('click', () => abort.abort());
      };
      try {
        render(null, 'Preparing…');
        const fresh = await convertClipForDecode(clip, abort, render);
        opts.apply(clip, fresh);
        outcome.converted++;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          outcome.cancelled = true;
          break;
        }
        outcome.failed.push(
          `${clip.name}: ${err instanceof Error ? err.message : String(err)}`,
        );
        void logError('ffmpeg_decode_fix_error', err, 'convertClipForDecode', {
          audioCodec: clip.audioCodecString ?? clip.audioCodec,
          videoCodec: clip.videoCodec,
        });
      }
    }
  } finally {
    decodeFixRunning = false;
    if (activeAbort === abort) activeAbort = null;
    setBusyState(false);
    recomputeAndRender();
  }
  return outcome;
}

/** Offer the decode fix for clips already in the queue (restore/export/manual). */
async function offerDecodeFixInQueue(
  targets: ClipMetadata[],
  context: DecodeFixContext,
): Promise<DecodeFixOutcome> {
  return offerDecodeFix(targets, { context, apply: swapQueueClip });
}

async function appendPendingFiles(
  items: PendingInputFile[],
  position: 'intro' | 'append' | 'outro',
): Promise<void> {
  if (!items.length) return;
  const batchStart = performance.now();
  const probed: ClipMetadata[] = [];
  const failures: string[] = [];
  const convertible: PendingInputFile[] = [];
  const wasEmpty = clips.length === 0;

  // Advanced is a video queue; pure audio files belong to Easy's Audio mode.
  if (currentUiMode === 'advanced') {
    const audioItems = items.filter((i) => isAudioFileName(i.file.name, i.file.type));
    if (audioItems.length) {
      failures.push(
        ...audioItems.map(
          (i) => `${i.file.name}: audio files work in Easy mode's Audio journey, not Advanced.`,
        ),
      );
      items = items.filter((i) => !audioItems.includes(i));
      if (!items.length) {
        alert(`Some files need attention:\n${failures.join('\n')}`);
        return;
      }
    }
  }

  compatBanner.className = 'callout easy-alert';
  compatBanner.innerHTML = `${ICONS.info}<div class="callout-body">Inspecting headers for ${items.length} file(s)…</div>`;

  for (const item of items) {
    const fileStart = performance.now();
    try {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const meta = await probeVideoFile(item.file, id, item.fileHandle);
      probed.push(meta);
    } catch (err) {
      if (isUnsupportedFormatError(err)) {
        convertible.push(item);
      } else {
        failures.push(`${item.file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
      void logError(
        'probe_error',
        err,
        'probeVideoFile',
        { fileName: item.file.name, fileSize: item.file.size },
        { probeMs: Math.round(performance.now() - fileStart) },
      );
    }
  }

  if (convertible.length) {
    const converted = await offerFfmpegFallback(convertible, failures);
    probed.push(...converted);
  }

  // Clips that probed fine but carry audio/video this browser cannot decode
  // (Dolby ec-3 is the classic case): offer the on-device conversion now,
  // so editing, preview, captions and export all work. Declining keeps the
  // clip as-is for lossless joining.
  const decodeFix = await offerDecodeFix(probed, {
    context: 'add',
    apply: (oldClip, fresh) => {
      const idx = probed.findIndex((c) => c.id === oldClip.id);
      if (idx >= 0) probed[idx] = fresh;
    },
  });
  failures.push(...decodeFix.failed);

  if (failures.length) {
    alert(`Some files need attention:\n${failures.join('\n')}`);
  }

  if (position === 'intro') {
    clips = [...probed, ...clips];
  } else {
    clips = [...clips, ...probed];
  }

  // An audio file in Easy means this is an Audio project (it has no picture
  // to export as video), whatever card was tapped at the start.
  if (
    currentUiMode === 'simple' &&
    !audioOnlySelected() &&
    probed.some((c) => !c.width && !c.height)
  ) {
    selectedOutputKind = 'audio';
    try {
      localStorage.setItem(OUTPUT_KIND_KEY, 'audio');
    } catch {
      // choice just isn't remembered
    }
  }

  // Smart shape: first video clip of a fresh Video project sets Portrait/
  // Landscape unless the user already picked a shape themselves.
  if (wasEmpty && !formatManuallyChosen && !audioOnlySelected()) {
    const firstVideo = clips.find((c) => c.width && c.height);
    const guessed = firstVideo ? guessEasyFormat(firstVideo.width!, firstVideo.height!) : null;
    if (guessed && guessed !== selectedEasyFormat) {
      selectedEasyFormat = guessed;
      try {
        localStorage.setItem(EASY_FORMAT_KEY, guessed);
      } catch {
        // choice just isn't remembered
      }
    }
  }

  recomputeAndRender();
  if (currentUiMode === 'simple' && easyScreen === 'format' && clips.length > 0) {
    setEasyScreen('add');
  }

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

function estimateOutputBytes(
  qualityChoice: EasyQualityChoice = selectedEasyQuality,
): { bytes: number; label: string } {
  const cfg = activeExportConfig(qualityChoice);
  if (cfg.audioOnly) {
    const totalDur = clips.reduce((acc, c) => acc + clipTrimmedDuration(c), 0);
    const bytes = estimateAudioOnlyBytes(
      totalDur,
      audioOnlyChannels(clips),
      cfg.audioFormat ?? 'mp3',
    );
    return { bytes, label: `~${fmtSize(bytes)} (Audio)` };
  }
  const willReencode =
    cfg.mode === 'reencode' ||
    (cfg.mode === 'auto' &&
      Boolean(compat && chooseMixPlan('auto', compat, planOptions(cfg)) === 'reencode'));

  if (!willReencode) {
    const bytes = clips.reduce((acc, c) => {
      const ratio = c.durationSec > 0 ? clipTrimmedDuration(c) / c.durationSec : 1;
      return acc + c.sizeBytes * Math.min(1, Math.max(0, ratio));
    }, 0);
    return { bytes, label: `~${fmtSize(bytes)} (Lossless)` };
  }

  const exact = exactResolutionForTarget(cfg.targetResolution);
  const refShortSide = exact
    ? Math.min(exact.width, exact.height)
    : cfg.targetResolution === '4k'
      ? 2160
      : cfg.targetResolution === '1080p'
        ? 1080
        : cfg.targetResolution === '720p'
          ? 720
          : Math.min(
              clips[compat?.referenceIndex ?? 0]?.width ?? 1920,
              clips[compat?.referenceIndex ?? 0]?.height ?? 1080,
            );

  const tier =
    refShortSide >= 1800 ? '4k' : refShortSide >= 1300 ? '1440p' : refShortSide >= 900 ? '1080p' : '720p';
  // Mirrors the encoder's resolution-scaled bitrate (QUALITY_HIGH in Easy):
  // 4K gets ~3.5x the 1080 bitrate so it isn't starved, 1440 ~1.8x.
  const mbpsTable: Record<'4k' | '1440p' | '1080p' | '720p', Record<QualityPreset, number>> = {
    '4k': { compact: 12, balanced: 20, high: 35 },
    '1440p': { compact: 6, balanced: 10, high: 18 },
    '1080p': { compact: 3.5, balanced: 6, high: 10 },
    '720p': { compact: 2, balanced: 3.5, high: 5.5 },
  };

  const totalDur = clips.reduce((acc, c) => acc + clipTrimmedDuration(c), 0);
  const audioMbps = clips.some((c) => c.hasAudio) ? 0.16 : 0;
  const totalMbps = mbpsTable[tier][cfg.quality] + audioMbps;
  const bytes = totalDur * totalMbps * 125_000;
  const qualityName = cfg.quality.charAt(0).toUpperCase() + cfg.quality.slice(1);
  return { bytes, label: `~${fmtSize(bytes)} (${qualityName})` };
}

function updateEstimateUI(): void {
  if (clips.length < 1) {
    estimateRow.style.display = 'none';
    planBadge.style.display = 'none';
    mixEstimate.textContent = '';
    updateNamePreview();
    return;
  }
  estimateRow.style.display = 'flex';
  estimateLabel.textContent = audioOnlySelected()
    ? 'Finished audio size (approx.)'
    : 'Finished video size (approx.)';
  estimateVal.textContent = estimateOutputBytes().label;
  // Easy Preview is one clean page: the size rides on the Merge button.
  mixEstimate.textContent = estimateOutputBytes().label.replace(/\s*\(.*\)$/, '');
  updatePlanBadge();
  updateNamePreview();
}

function updatePlanBadge(): void {
  if (clips.length < 1 || !compat) {
    planBadge.style.display = 'none';
    return;
  }
  const cfg = activeExportConfig();
  const plan = describeExportPlan(cfg.mode, analyzeCompatibility(expandClipRanges(clips)), planOptions());
  planBadge.style.display = 'flex';
  planBadge.classList.toggle('is-reencode', plan.kind === 'reencode');
  planBadge.classList.toggle('is-audio', plan.kind === 'audio');
  if (currentUiMode === 'simple') {
    if (audioOnlySelected()) {
      planLabel.textContent = 'Ready — audio only, small file';
      planDetail.textContent = `Just the sound of your trimmed sequence, as an ${selectedAudioFormat.toUpperCase()} audio file.`;
      return;
    }
    planLabel.textContent =
      plan.kind === 'lossless'
        ? clips.length === 1
          ? 'Ready — saved instantly, no quality loss'
          : 'Ready — joins instantly, no quality loss'
        : plan.kind === 'audio'
          ? 'Ready — video untouched, sound evened out'
          : 'Ready — ClipJoin will prepare your videos';
    const dims = activeExactResolution() ?? easyFormatDimensions(selectedEasyFormat);
    planDetail.textContent =
      plan.kind === 'reencode'
        ? `ClipJoin will fit ${clips.length === 1 ? 'your video' : 'everything'} into ${selectedEasyFormat === 'portrait' ? 'Portrait' : 'Landscape'} (${dims.width}×${dims.height}) for you.`
        : 'This is the fastest way, and quality stays exactly as it is.';
    return;
  }
  planLabel.textContent = plan.label;
  planDetail.textContent = plan.detail;
}

const snapCache = new Map<string, number[] | 'pending'>();

/**
 * Quiet one-line status under the timeline (reserved height, so text coming
 * and going never moves the editor). Currently: lossless keyframe snap note.
 */
function updateTrimStatus(clip: ClipMetadata, starts: number[] | null): void {
  const statusEl = clipRowEls.get(clip.id)?.querySelector<HTMLElement>('.trim-status');
  if (!statusEl) return;
  const ranges = getRanges(clip);
  const notes = (starts ?? [])
    .map((s, k) => (ranges[k] && ranges[k].start - s > 0.05 ? fmtTimestampInput(s) : null))
    .filter((s): s is string => s !== null);
  statusEl.textContent = notes.length
    ? `Lossless cut starts at ${notes.join(', ')} (nearest keyframe)`
    : '';
  statusEl.classList.toggle('is-visible', notes.length > 0);
}

/**
 * Keyframe-snapped part starts for a clip when the export will be lossless, or null.
 * Computed in the background from the file index; re-renders the queue once known.
 */
function losslessStartsFor(clip: ClipMetadata): number[] | null {
  if (!compat || clips.length < 1 || audioOnlySelected()) return null;
  // Audio-only re-encode still copies video packets, so the keyframe snap applies.
  if (describeExportPlan(activeExportConfig().mode, compat, planOptions()).kind === 'reencode') return null;
  if (!isClipTrimmed(clip)) return null;
  const key = `${clip.id}|${JSON.stringify(getRanges(clip))}`;
  const cached = snapCache.get(key);
  if (cached === 'pending') return null;
  if (cached) return cached;
  snapCache.set(key, 'pending');
  void losslessPartStarts(clip)
    .then((starts) => {
      snapCache.set(key, starts);
      if (isBusy) return;
      // Patch the open editor in place. A full re-render here rebuilt the
      // whole queue mid-trim — the main cause of the window "jumping".
      const timeline = openTimelines.get(clip.id);
      if (timeline && clipRowEls.has(clip.id)) {
        timeline.setSnappedStarts(starts);
        updateTrimStatus(clip, starts);
      } else {
        renderQueue();
      }
    })
    .catch(() => snapCache.delete(key));
  return null;
}

/**
 * Build the copy-pasteable YouTube chapter list from the real output
 * timeline. Advanced shows it in the progress area; Easy offers it in the
 * success sheet instead (the progress overlay has no room for it and
 * trapped users there).
 */
function showChapters(segments: MixSegment[]): void {
  if (segments.length === 0 || clips.length < 2) {
    lastExportChapters = null;
    chaptersBox.style.display = 'none';
    return;
  }
  const chapters = buildChapters(clips, segments);
  const totalSec = Math.max(...segments.map((s) => s.endSec));
  const text = formatYouTubeChapters(chapters);
  const warnings = youTubeChapterWarnings(chapters, totalSec);
  lastExportChapters = { text, warnings };
  chaptersText.textContent = text;
  chaptersWarn.textContent = warnings.join(' ');
  chaptersWarn.style.display = warnings.length ? 'block' : 'none';
  chaptersBox.style.display = currentUiMode === 'simple' ? 'none' : 'flex';
}

function showMergedSubtitles(
  segments: MixSegment[],
  exportFileName: string,
  embedded: boolean,
): void {
  const merged = remapCaptionsForMix(clips, segments);
  lastMergedCaptionsCues = merged;
  lastMergedCaptionsBase = exportFileName.replace(/\.[^.]+$/, '') || 'captions';
  if (merged.length === 0) {
    lastExportSubtitles = null;
    subtitlesBox.style.display = 'none';
    return;
  }
  lastExportSubtitles = { cueCount: merged.length, embedded };
  subtitlesTitle.textContent = `Merged Subtitles · ${merged.length} cue${merged.length === 1 ? '' : 's'}`;
  subtitlesMeta.textContent = embedded
    ? 'Embedded as a soft WebVTT CC track inside the video file.'
    : 'Caption track embedding was off in Export settings; download .srt or .vtt sidecar above.';
  subtitlesBox.style.display = currentUiMode === 'simple' ? 'none' : 'flex';
}

function downloadMergedSrt(): void {
  if (lastMergedCaptionsCues.length === 0) return;
  triggerTextDownload(
    `${lastMergedCaptionsBase}.srt`,
    formatSrt(lastMergedCaptionsCues),
    'application/x-subrip;charset=utf-8',
  );
}

function downloadMergedVtt(): void {
  if (lastMergedCaptionsCues.length === 0) return;
  triggerTextDownload(
    `${lastMergedCaptionsBase}.vtt`,
    formatVtt(lastMergedCaptionsCues),
    'text/vtt;charset=utf-8',
  );
}

downloadMergedSrtBtn.addEventListener('click', downloadMergedSrt);

downloadMergedVttBtn.addEventListener('click', downloadMergedVtt);

/*
 * Progress sheet exit. In Easy it floats over Preview, so a finished or
 * failed job must never leave it covering the page with no way back
 * (the chapters trap). The ✕ shows only in finished/error states —
 * while a job runs, Cancel is the exit.
 */
function dismissProgressSheet(): void {
  progressBox.classList.remove('active');
  chaptersBox.style.display = 'none';
  subtitlesBox.style.display = 'none';
  progressCloseBtn.hidden = true;
}

progressCloseBtn.addEventListener('click', () => {
  if (isBusy) return;
  dismissProgressSheet();
  mixBtn.focus({ preventScroll: true });
});

function recomputeAndRender(): void {
  compat = clips.length > 0 ? analyzeCompatibility(clips) : null;
  updateModeDescription();
  renderQueue();
  onQueueChanged();
}

function moveClip(index: number, delta: number, refocusGrip = false): void {
  const target = index + delta;
  if (target < 0 || target >= clips.length || isBusy) return;
  const copy = [...clips];
  const [item] = copy.splice(index, 1);
  copy.splice(target, 0, item);
  clips = copy;
  markReorderLearned();
  recomputeAndRender();
  if (refocusGrip) {
    queueList
      .querySelectorAll<HTMLElement>('.clip-row')
      [target]?.querySelector<HTMLElement>('.row-leading')
      ?.focus({ preventScroll: true });
  }
}

/** Commit a drag reorder from slot `from` to slot `to` (same path as arrows). */
function reorderClipTo(from: number, to: number): void {
  if (from === to || isBusy) return;
  const order = reorderVisualOrder(clips.length, from, to);
  clips = order.map((i) => clips[i]);
  markReorderLearned();
  recomputeAndRender();
}

function removeClip(index: number): void {
  if (isBusy) return;
  const removed = clips[index];
  if (removed) {
    openTrimIds.delete(removed.id);
    captionErrors.delete(removed.id);
    if (activeCaptionJob?.clipId === removed.id) {
      captionAbort?.abort();
    }
    if (audioPreview.getState().clipId === removed.id) audioPreview.stop();
    if (finalPreview.currentClipId === removed.id) stopFinalPreview();
    void deleteOpfsConversion(removed.opfsTempName);
  }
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
    // With in-band headers, a different SPS/PPS or H.264 level no longer needs converting.
    if (
      inbandActive() &&
      refClip &&
      clip &&
      diffs.every((d) => d === 'SPS/PPS' || d === 'Codec' || d === 'Audio') &&
      !inbandMismatch(refClip, clip)
    ) {
      return false;
    }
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

  // Normalizing decodes the clip, so Dolby/undecodable audio gets the
  // conversion offer first; declined clips are left out of this job.
  const undecodable = indices
    .map((idx) => clips[idx])
    .filter((c): c is ClipMetadata => Boolean(c && needsDecodeFix(c)));
  if (undecodable.length > 0) {
    await offerDecodeFixInQueue(undecodable, 'manual');
    indices = indices.filter((idx) => clips[idx] && !needsDecodeFix(clips[idx]));
    if (indices.length === 0 || isBusy || !compat) return;
  }

  const reference = clips[compat.referenceIndex];
  if (!reference) return;

  const jobStart = performance.now();
  audioPreview.stop();
  setBusyState(true);
  renderQueue();
  await acquireWakeLock();

  progressBox.classList.add('active');
  jobStatusLabel.textContent = 'Normalizing Clips…';
  progressCloseBtn.hidden = true;
  jobError.style.display = 'none';
  chaptersBox.style.display = 'none';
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
        const base = targetClip.name.replace(/\.[^.]+$/, '').replace(/(_matched)+$/i, '');
        normalizedFile = new File([blob], `${base}_matched.${selectedContainer}`, {
          type: blob.type,
        });
      } finally {
        activeWorker?.terminate();
        activeWorker = null;
      }

      const freshClip = await probeVideoFile(normalizedFile, targetClip.id);
      freshClip.normalizedTargetKey = buildNormTargetKey(reference);
      // The converted file has the same timeline, so keep the user's trim parts and gain.
      setRanges(freshClip, getRanges(targetClip));
      if (targetClip.audioGainDb !== undefined) freshClip.audioGainDb = targetClip.audioGainDb;
      if (targetClip.audioMuted) freshClip.audioMuted = true;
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
      if (compat.inbandVideoOk && compat.audioMatches) {
        jobStageLabel.textContent = inbandActive()
          ? `Resolution, FPS, and audio now match. Lossless ${selectedContainer === 'mkv' ? 'in-band header' : 'avc3'} export is ready.`
          : 'Resolution, FPS, and audio now match. Turn on "In-band headers (avc3)" for lossless export, or use Auto/Re-encode.';
      } else if (onlySpsDiffs) {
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
      jobError.textContent = classifyExportError(err).friendlyMessage;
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
    setBusyState(false);
    progressCloseBtn.hidden = false;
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

/* ---- Easy thumbnails: one small frame per clip, decoded lazily, one at a time ---- */
const thumbCache = new Map<string, string | 'pending' | null>();
let thumbQueue: Promise<void> = Promise.resolve();

function thumbnailFor(clip: ClipMetadata): string | null {
  const cached = thumbCache.get(clip.id);
  if (cached !== undefined) return cached === 'pending' ? null : cached;
  if (!clip.canDecodeVideo) {
    thumbCache.set(clip.id, null);
    return null;
  }
  thumbCache.set(clip.id, 'pending');
  const at = Math.min(Math.max(0.5, clip.trimStart + 0.5), Math.max(0.5, clip.durationSec - 0.1));
  thumbQueue = thumbQueue.then(async () => {
    const blob = await grabThumbnail(clip.file, at);
    // The clip may have been removed while decoding; don't leak the URL then.
    if (!clips.some((c) => c.id === clip.id)) {
      thumbCache.delete(clip.id);
      return;
    }
    const url = blob ? URL.createObjectURL(blob) : null;
    thumbCache.set(clip.id, url);
    if (currentUiMode !== 'simple' || isBusy) return;
    if (focusedClipId === clip.id) {
      // Late frame arriving inside the open editor: swap the poster and
      // filmstrip in place (absolutely positioned, zero layout shift)
      // instead of rebuilding the editor under the user's hands.
      const rowEl = clipRowEls.get(clip.id);
      const poster = rowEl?.querySelector<HTMLElement>('.trim-poster');
      if (poster && url) poster.innerHTML = `<img class="trim-poster-img" src="${url}" alt="" />`;
      openTimelines.get(clip.id)?.setFilmstrip(url);
    } else if (!focusedClipId) {
      renderQueue();
    }
  });
  return null;
}

function pruneThumbnails(): void {
  const live = new Set(clips.map((c) => c.id));
  thumbCache.forEach((url, id) => {
    if (!live.has(id)) {
      if (url && url !== 'pending') URL.revokeObjectURL(url);
      thumbCache.delete(id);
    }
  });
  if (focusedClipId && !live.has(focusedClipId)) {
    focusedClipId = null;
    document.documentElement.dataset.easyFocus = '';
    document.body.dataset.easyFocus = '';
  }
}

const THUMB_PLACEHOLDER =
  '<span class="easy-thumb-fallback" aria-hidden="true"><svg class="sf" viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10.5 9.5 4 2.5-4 2.5v-5Z" fill="currentColor" stroke="none"/></svg></span>';

const AUDIO_THUMB =
  '<span class="easy-thumb-fallback is-audio" aria-hidden="true"><svg class="sf" viewBox="0 0 24 24"><path d="M9 18.5V6l10-2v11.5"/><circle cx="6.5" cy="18.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/></svg></span>';

/** Scissors badge on every Easy thumbnail: "this picture is a button". */
const EDIT_BADGE = `<span class="easy-thumb-edit-badge" aria-hidden="true">${ICONS.scissors}</span>`;

/**
 * Whether the first thumbnail should gently pulse to invite a tap:
 * first-time users only, never while busy or behind a dialog/gate.
 */
function thumbnailInviteActive(): boolean {
  return (
    shouldShowThumbnailEditHint(thumbnailEditLearned, clips.length) &&
    !isBusy &&
    !resumeGateOpen &&
    document.body.dataset.advancedPrompt !== '1'
  );
}

function thumbHtml(clip: ClipMetadata): string {
  if (!clip.width && !clip.height) return AUDIO_THUMB;
  const url = thumbnailFor(clip);
  return url ? `<img class="easy-thumb-img" src="${url}" alt="" />` : THUMB_PLACEHOLDER;
}

/*
 * Final preview (Preview screen): plays the finished video before making
 * it — clips in order, only kept ranges, per-clip volume — inside a stage
 * framed exactly like the chosen Portrait/Landscape output. One <video>
 * element walks the segment sequence; object URLs are cached per clip and
 * revoked when a clip leaves the queue.
 */
interface FinalPreviewState {
  signature: string;
  segments: PreviewSegment[];
  index: number;
  playing: boolean;
  started: boolean;
  ended: boolean;
  loading: boolean;
  currentClipId: string | null;
  urls: Map<string, string>;
  failedClipIds: Set<string>;
  token: number;
  raf: number | null;
}

const finalPreview: FinalPreviewState = {
  signature: '',
  segments: [],
  index: 0,
  playing: false,
  started: false,
  ended: false,
  loading: false,
  currentClipId: null,
  urls: new Map(),
  failedClipIds: new Set(),
  token: 0,
  raf: null,
};

function finalPreviewSignature(): string {
  return JSON.stringify(
    clips.map((c) => [
      c.id,
      c.sizeBytes,
      getRanges(c),
      c.audioGainDb ?? 0,
      Boolean(c.audioMuted),
      c.hasAudio,
    ]),
  );
}

/** Short seeker label: 0:12, or 1:02:03 past an hour. */
function fmtPreviewTime(sec: number): string {
  const rounded = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const ss = String(rounded % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

let finalPreviewScrubbing = false;

function updateFinalPreviewProgress(): void {
  const { segments, index } = finalPreview;
  const total = previewTotalDuration(segments);
  const elapsed = finalPreview.ended
    ? total
    : previewElapsedAt(segments, index, easyPreviewVideo.currentTime || 0);
  easyPreviewTimeCurrent.textContent = fmtPreviewTime(elapsed);
  easyPreviewTimeEnd.textContent = fmtPreviewTime(total);
  if (!finalPreviewScrubbing) {
    easyPreviewSeek.value = String(total > 0 ? Math.round((elapsed / total) * 1000) : 0);
  }
  easyPreviewSeek.disabled = isBusy || segments.length === 0;
  easyPreviewSeek.setAttribute(
    'aria-valuetext',
    `${fmtPreviewTime(elapsed)} of ${fmtPreviewTime(total)}`,
  );
  easyPreviewSegments.querySelectorAll<HTMLElement>('.easy-preview-seg-fill').forEach((fill, i) => {
    const seg = segments[i];
    const progress = !seg
      ? 0
      : finalPreview.ended || i < index
        ? 1
        : i > index
          ? 0
          : previewSegmentProgress(seg, easyPreviewVideo.currentTime || seg.start);
    fill.style.transform = `scaleX(${progress})`;
  });
}

function updateFinalPreviewUI(): void {
  const { playing, ended, started, segments } = finalPreview;
  easyPreviewStage.classList.toggle('is-playing', playing);
  easyPreviewPlayBtn.innerHTML = ended ? ICONS.reset : playing ? ICONS.pause : ICONS.play;
  const label = ended ? 'Watch again' : playing ? 'Pause preview' : 'Play preview';
  easyPreviewPlayBtn.setAttribute('aria-label', label);
  easyPreviewPlayBtn.title = label;
  easyPreviewPlayBtn.disabled = isBusy || segments.length === 0;
  easyPreviewRestartBtn.disabled = isBusy || segments.length === 0 || !started;
  updateFinalPreviewProgress();
}

function cancelFinalPreviewRaf(): void {
  if (finalPreview.raf !== null) cancelAnimationFrame(finalPreview.raf);
  finalPreview.raf = null;
}

function finalPreviewTick(): void {
  finalPreview.raf = null;
  if (!finalPreview.playing) return;
  const segment = finalPreview.segments[finalPreview.index];
  if (!segment) return;
  if (!finalPreview.loading && easyPreviewVideo.currentTime >= segment.end - 0.04) {
    advanceFinalPreview();
    return;
  }
  updateFinalPreviewProgress();
  finalPreview.raf = requestAnimationFrame(finalPreviewTick);
}

function startFinalPreviewRaf(): void {
  cancelFinalPreviewRaf();
  finalPreview.raf = requestAnimationFrame(finalPreviewTick);
}

function finishFinalPreview(): void {
  finalPreview.playing = false;
  finalPreview.ended = true;
  finalPreview.loading = false;
  cancelFinalPreviewRaf();
  easyPreviewVideo.pause();
  updateFinalPreviewUI();
}

function advanceFinalPreview(): void {
  const next = finalPreview.index + 1;
  if (next >= finalPreview.segments.length) {
    finishFinalPreview();
    return;
  }
  loadFinalPreviewSegment(next, true);
}

/** A clip the browser cannot play: note it, skip it, keep previewing the rest. */
function failFinalPreviewSegment(segment: PreviewSegment, token: number): void {
  if (token !== finalPreview.token) return;
  finalPreview.token++;
  finalPreview.failedClipIds.add(segment.clipId);
  easyPreviewNote.textContent = "Preview can't play one clip here — making the video may still work.";
  easyPreviewNote.hidden = false;
  const next = finalPreview.segments.findIndex(
    (s, i) => i > finalPreview.index && !finalPreview.failedClipIds.has(s.clipId),
  );
  if (next === -1) {
    finalPreview.playing = false;
    finalPreview.started = false;
    finalPreview.loading = false;
    cancelFinalPreviewRaf();
    easyPreviewVideo.pause();
    easyPreviewStage.classList.remove('has-frame');
    updateFinalPreviewUI();
    return;
  }
  loadFinalPreviewSegment(next, true);
}

function loadFinalPreviewSegment(index: number, autoplay: boolean, startAt?: number): void {
  const segment = finalPreview.segments[index];
  if (!segment) {
    finishFinalPreview();
    return;
  }
  const clip = clips.find((c) => c.id === segment.clipId);
  if (!clip) {
    finalPreview.index = index;
    advanceFinalPreview();
    return;
  }
  finalPreview.index = index;
  finalPreview.loading = true;
  const token = ++finalPreview.token;
  easyPreviewVideo.volume = segment.volume;
  easyPreviewVideo.muted = segment.volume === 0;

  const seekAndPlay = () => {
    if (token !== finalPreview.token) return;
    try {
      easyPreviewVideo.currentTime = startAt ?? segment.start;
    } catch {
      // Seeking can throw before metadata; the play attempt below surfaces it.
    }
    // currentTime reports the seek target immediately, so end-of-range
    // detection is safe from here — including same-clip next parts, where
    // no fresh 'playing' event fires to clear the loading flag.
    finalPreview.loading = false;
    updateFinalPreviewUI();
    if (!autoplay || !finalPreview.playing) {
      // Scrubbing while paused: reveal the frame at the seek point.
      if (startAt !== undefined) {
        easyPreviewVideo.addEventListener(
          'seeked',
          () => easyPreviewStage.classList.add('has-frame'),
          { once: true },
        );
      }
      return;
    }
    startFinalPreviewRaf();
    easyPreviewVideo.play().catch((err: unknown) => {
      if (token !== finalPreview.token) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        finalPreview.playing = false;
        finalPreview.loading = false;
        cancelFinalPreviewRaf();
        updateFinalPreviewUI();
        return;
      }
      failFinalPreviewSegment(segment, token);
    });
  };

  if (finalPreview.currentClipId !== segment.clipId || !easyPreviewVideo.src) {
    finalPreview.currentClipId = segment.clipId;
    let url = finalPreview.urls.get(segment.clipId);
    if (!url) {
      url = URL.createObjectURL(clip.file);
      finalPreview.urls.set(segment.clipId, url);
    }
    easyPreviewVideo.src = url;
    easyPreviewVideo.load();
    const onMeta = () => {
      cleanup();
      seekAndPlay();
    };
    const onError = () => {
      cleanup();
      failFinalPreviewSegment(segment, token);
    };
    const timer = window.setTimeout(() => {
      cleanup();
      if (easyPreviewVideo.readyState < 1) failFinalPreviewSegment(segment, token);
    }, 6000);
    const cleanup = () => {
      window.clearTimeout(timer);
      easyPreviewVideo.removeEventListener('loadedmetadata', onMeta);
      easyPreviewVideo.removeEventListener('error', onError);
    };
    easyPreviewVideo.addEventListener('loadedmetadata', onMeta);
    easyPreviewVideo.addEventListener('error', onError);
    if (easyPreviewVideo.readyState >= 1) onMeta();
  } else if (easyPreviewVideo.readyState >= 1) {
    seekAndPlay();
  } else {
    easyPreviewVideo.addEventListener('loadedmetadata', seekAndPlay, { once: true });
  }
  updateFinalPreviewUI();
}

function restartFinalPreview(): void {
  if (isBusy || finalPreview.segments.length === 0) return;
  audioPreview.stop();
  finalPreview.failedClipIds.clear();
  easyPreviewNote.hidden = true;
  finalPreview.ended = false;
  finalPreview.started = true;
  finalPreview.playing = true;
  loadFinalPreviewSegment(0, true);
  startFinalPreviewRaf();
  updateFinalPreviewUI();
}

function toggleFinalPreview(): void {
  if (isBusy || finalPreview.segments.length === 0) return;
  if (finalPreview.playing) {
    finalPreview.playing = false;
    cancelFinalPreviewRaf();
    easyPreviewVideo.pause();
    updateFinalPreviewUI();
    return;
  }
  if (finalPreview.ended || !finalPreview.started) {
    restartFinalPreview();
    return;
  }
  audioPreview.stop();
  finalPreview.playing = true;
  const segment = finalPreview.segments[finalPreview.index];
  easyPreviewVideo.play().catch((err: unknown) => {
    if (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'NotAllowedError')) {
      finalPreview.playing = false;
      cancelFinalPreviewRaf();
      updateFinalPreviewUI();
      return;
    }
    if (segment) failFinalPreviewSegment(segment, finalPreview.token);
  });
  startFinalPreviewRaf();
  updateFinalPreviewUI();
}

/** Stop and reset the preview (leaving the screen, exporting, Advanced…). */
function stopFinalPreview(): void {
  finalPreview.token++;
  finalPreview.playing = false;
  finalPreview.started = false;
  finalPreview.ended = false;
  finalPreview.loading = false;
  finalPreview.index = 0;
  finalPreview.currentClipId = null;
  cancelFinalPreviewRaf();
  easyPreviewVideo.pause();
  easyPreviewVideo.removeAttribute('src');
  easyPreviewVideo.load();
  easyPreviewStage.classList.remove('has-frame');
  updateFinalPreviewUI();
}

/**
 * Keep the preview in sync with the queue and the chosen format. Rebuilds
 * the sequence only when clips/ranges/volume actually change, so switching
 * Portrait/Landscape mid-preview just re-frames the stage and keeps playing.
 */
function syncFinalPreview(): void {
  easyPreviewStage.classList.toggle('is-portrait', selectedEasyFormat === 'portrait');
  easyPreviewStage.classList.toggle('is-landscape', selectedEasyFormat === 'landscape');
  // Audio only: the stage becomes an audio player (music artwork over the
  // still-playing sequence); the video element keeps providing the sound.
  easyPreviewStage.classList.toggle('is-audio-only', audioOnlySelected());
  easyPreviewVideo.setAttribute(
    'aria-label',
    audioOnlySelected() ? 'Preview of your finished audio' : 'Preview of your finished video',
  );

  const liveIds = new Set(clips.map((c) => c.id));
  finalPreview.urls.forEach((url, id) => {
    if (!liveIds.has(id)) {
      URL.revokeObjectURL(url);
      finalPreview.urls.delete(id);
    }
  });

  const signature = finalPreviewSignature();
  if (signature !== finalPreview.signature) {
    const wasPlaying = finalPreview.playing;
    stopFinalPreview();
    finalPreview.signature = signature;
    finalPreview.segments = buildPreviewSequence(clips);
    finalPreview.failedClipIds.clear();
    easyPreviewNote.hidden = true;
    easyPreviewSegments.innerHTML = finalPreview.segments
      .map(
        (s) =>
          `<span class="easy-preview-seg" style="flex-grow:${Math.max(1, s.duration)}"><span class="easy-preview-seg-fill"></span></span>`,
      )
      .join('');
    if (wasPlaying && currentUiMode === 'simple' && easyScreen === 'merge' && !isBusy) {
      // Queue changed under a playing preview (rare): restart cleanly.
      restartFinalPreview();
      return;
    }
  }
  if (!finalPreview.started) {
    easyPreviewPoster.innerHTML = clips.length ? thumbHtml(clips[0]) : THUMB_PLACEHOLDER;
  }
  if (isBusy && finalPreview.playing) stopFinalPreview();
  updateFinalPreviewUI();
}

easyPreviewStage.addEventListener('click', toggleFinalPreview);
easyPreviewRestartBtn.addEventListener('click', restartFinalPreview);

/** Seeker: jump anywhere in the finished sequence, playing or paused. */
function seekFinalPreviewTo(elapsedSec: number): void {
  const target = previewSegmentAtTime(finalPreview.segments, elapsedSec);
  if (!target || isBusy) return;
  audioPreview.stop();
  finalPreview.failedClipIds.delete(finalPreview.segments[target.index].clipId);
  finalPreview.ended = false;
  finalPreview.started = true;
  const wasPlaying = finalPreview.playing;
  if (
    target.index === finalPreview.index &&
    finalPreview.currentClipId === finalPreview.segments[target.index].clipId &&
    easyPreviewVideo.readyState >= 1
  ) {
    try {
      easyPreviewVideo.currentTime = target.sourceTime;
    } catch {
      // Seeking can throw before metadata; load path below recovers.
      loadFinalPreviewSegment(target.index, wasPlaying, target.sourceTime);
    }
    updateFinalPreviewUI();
    return;
  }
  loadFinalPreviewSegment(target.index, wasPlaying, target.sourceTime);
  if (wasPlaying) startFinalPreviewRaf();
}

easyPreviewSeek.addEventListener('input', () => {
  finalPreviewScrubbing = true;
  const total = previewTotalDuration(finalPreview.segments);
  seekFinalPreviewTo((Number(easyPreviewSeek.value) / 1000) * total);
});
easyPreviewSeek.addEventListener('change', () => {
  finalPreviewScrubbing = false;
  updateFinalPreviewProgress();
});
easyPreviewVideo.addEventListener('playing', () => {
  finalPreview.loading = false;
  easyPreviewStage.classList.add('has-frame');
  if (finalPreview.playing) startFinalPreviewRaf();
});
easyPreviewVideo.addEventListener('ended', () => {
  if (finalPreview.playing && !finalPreview.loading) advanceFinalPreview();
});
easyPreviewVideo.addEventListener('timeupdate', () => {
  if (finalPreview.playing && !finalPreview.loading) updateFinalPreviewProgress();
});

const hintCollapseTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/**
 * Show a teaching hint pill with `text`, or collapse it smoothly when text
 * is null (height + opacity animate to zero, then it hides) so the content
 * below glides up instead of jumping.
 */
function setTeachingHint(hint: HTMLElement, text: string | null): void {
  const label = hint.querySelector('span');
  const pending = hintCollapseTimers.get(hint);
  if (text !== null) {
    if (pending) clearTimeout(pending);
    hintCollapseTimers.delete(hint);
    hint.classList.remove('is-collapsing');
    hint.style.height = '';
    hint.style.opacity = '';
    hint.style.marginBottom = '';
    hint.hidden = false;
    if (label && label.textContent !== text) label.textContent = text;
    return;
  }
  if (hint.hidden || pending) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced || hint.offsetHeight === 0) {
    hint.hidden = true;
    return;
  }
  hint.style.height = `${hint.offsetHeight}px`;
  hint.classList.add('is-collapsing');
  requestAnimationFrame(() => {
    hint.style.height = '0px';
    hint.style.opacity = '0';
    hint.style.marginBottom = '0px';
  });
  hintCollapseTimers.set(
    hint,
    setTimeout(() => {
      hintCollapseTimers.delete(hint);
      hint.hidden = true;
      hint.classList.remove('is-collapsing');
      hint.style.height = '';
      hint.style.opacity = '';
      hint.style.marginBottom = '';
    }, 280),
  );
}

/**
 * Keep every Easy screen in sync with the queue: format cards, Add-screen
 * thumbnails + Next, Edit Next, Merge summary + Back, all from renderQueue.
 */
function updateEasyWizard(totalDur: number): void {
  pruneThumbnails();
  const ready = clips.length >= 1 && !isBusy;

  // Start page: Video vs Audio, last-used mode enlarged.
  for (const [btn, kind] of [
    [modeVideoBtn, 'video'],
    [modeAudioBtn, 'audio'],
  ] as const) {
    const on = selectedOutputKind === kind;
    btn.classList.toggle('is-selected', on);
    btn.setAttribute('aria-checked', String(on));
    btn.disabled = isBusy;
  }
  const addTitleSpan = easyAddTitle.querySelector('span');
  if (addTitleSpan) {
    addTitleSpan.textContent = audioOnlySelected() ? 'Add audio or videos' : 'Add videos';
  }
  const addLabel = easyAddBtn.querySelector('.easy-add-label');
  if (addLabel) {
    addLabel.textContent = audioOnlySelected() ? 'Add audio or videos' : 'Add videos';
  }
  easyAddGrid.setAttribute('aria-label', audioOnlySelected() ? 'Added audio and videos' : 'Added videos');

  // First-time teaching, one hint at a time: "Tap a video to trim it" on
  // both screens whose thumbnails open the editor (Add + Edit) until the
  // editor has been opened once; then, on Edit only, "Drag ⋮⋮ or use
  // ↑ ↓ to reorder" until the first reorder. Hints collapse smoothly
  // instead of vanishing, so the queue never jumps.
  const showEditHint = shouldShowThumbnailEditHint(thumbnailEditLearned, clips.length);
  const trimHintText = audioOnlySelected() ? 'Tap to trim' : 'Tap a video to trim it';
  setTeachingHint(easyAddEditHint, showEditHint ? trimHintText : null);
  setTeachingHint(
    easyEditHint,
    showEditHint
      ? trimHintText
      : shouldShowReorderHint(reorderLearned, clips.length, showEditHint)
        ? 'Drag ⋮⋮ or use ↑ ↓ to reorder'
        : null,
  );

  // No sound anywhere: audio-only has nothing to export, so fall back to
  // Video (in place, no re-render) and say why under the switch.
  const queueHasAudio = hasAnyAudio(clips);
  if (audioOnlySelected() && clips.length > 0 && !queueHasAudio) {
    selectedOutputKind = 'video';
    try {
      localStorage.setItem(OUTPUT_KIND_KEY, 'video');
    } catch {
      // choice just isn't remembered
    }
  }

  // Video | Audio only switch on the Preview screen. Pure audio files have
  // no picture to export, so Video is disabled while any are in the queue.
  const pureAudio = hasPureAudioClips();
  easyOutputSwitch.querySelectorAll<HTMLButtonElement>('[data-output-kind]').forEach((btn) => {
    const kind = btn.dataset.outputKind as OutputKind;
    const on = kind === selectedOutputKind;
    btn.classList.toggle('is-selected', on);
    btn.setAttribute('aria-checked', String(on));
    btn.disabled =
      isBusy ||
      (kind === 'audio' && clips.length > 0 && !queueHasAudio) ||
      (kind === 'video' && pureAudio);
  });
  easyOutputNote.hidden = !(clips.length > 0 && (!queueHasAudio || pureAudio));
  easyOutputNote.textContent = pureAudio
    ? 'Audio files have no picture — stays audio.'
    : 'These videos have no sound.';
  outputKindSegmented.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
    const on = btn.dataset.value === selectedOutputKind;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-checked', String(on));
    btn.disabled =
      isBusy ||
      (btn.dataset.value === 'audio' && clips.length > 0 && !queueHasAudio) ||
      (btn.dataset.value === 'video' && pureAudio);
  });
  outputKindHint.textContent = pureAudio
    ? 'This queue contains audio files with no picture, so output stays audio-only.'
    : clips.length > 0 && !queueHasAudio
      ? 'These videos have no sound, so audio-only export is unavailable.'
      : `Audio only exports just the sound of the trimmed sequence as an ${selectedAudioFormat.toUpperCase()} file${selectedAudioFormat === 'm4a' ? ' (OGG where AAC encoding is unavailable)' : ''}. Shape, container and resolution don't apply.`;
  // MP3 | M4A switch: Preview (Easy) and Export settings (Advanced),
  // only meaningful while audio-only is chosen.
  easyAudioFormat.hidden = !audioOnlySelected();
  easyAudioFormat.querySelectorAll<HTMLButtonElement>('[data-audio-format]').forEach((btn) => {
    const on = btn.dataset.audioFormat === selectedAudioFormat;
    btn.classList.toggle('is-selected', on);
    btn.setAttribute('aria-checked', String(on));
    btn.disabled = isBusy;
  });
  audioFormatSegmented.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
    const on = btn.dataset.value === selectedAudioFormat;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-checked', String(on));
    btn.disabled = isBusy || !audioOnlySelected();
  });
  if (
    audioOnlySelected() &&
    selectedAudioFormat === 'mp3' &&
    clips.length > 0 &&
    queueHasAudio &&
    !pureAudio &&
    mp3DownmixesSurround(clips)
  ) {
    easyOutputNote.hidden = false;
    easyOutputNote.textContent = 'Surround sound becomes stereo in MP3.';
  }

  // Quality switch (Preview): only when the highest source is above
  // 1080-class. Audio-only keeps the space reserved (invisible, disabled)
  // so toggling Video/Audio never jumps the layout.
  const highestTier = highestSourceTier();
  const showQuality = highestTier !== '1080' && clips.length > 0;
  easyQuality.hidden = !showQuality;
  easyQuality.classList.toggle('is-reserved', showQuality && audioOnlySelected());
  if (showQuality) {
    easyQualityOriginalName.textContent = qualityTierLabel(highestTier);
    easyQualityOriginalSize.textContent = estimateOutputBytes('original').label.replace(
      /\s*\(.*\)$/,
      '',
    );
    easyQuality1080Size.textContent = estimateOutputBytes('1080').label.replace(/\s*\(.*\)$/, '');
    easyQuality.querySelectorAll<HTMLButtonElement>('[data-easy-quality]').forEach((btn) => {
      const on = btn.dataset.easyQuality === selectedEasyQuality;
      btn.classList.toggle('is-selected', on);
      btn.setAttribute('aria-checked', String(on));
      btn.disabled = isBusy || audioOnlySelected();
    });
    const notes: string[] = [];
    if (qualityCapabilityNote) notes.push(qualityCapabilityNote);
    if (selectedEasyQuality === 'original' && someClipsBelowTier(clips, highestTier)) {
      notes.push('Some clips will be enlarged.');
    }
    if (selectedEasyQuality === 'original' && sourceExceeds4k(clips)) {
      notes.push('Original quality is capped at 4K.');
    }
    easyQualityNote.hidden = notes.length === 0 || audioOnlySelected();
    easyQualityNote.textContent = notes.join(' ');
  }

  // Top format switchers (Add / Edit / Preview; the focused editor's is
  // rebuilt with its header and already carries the current state).
  // Shape is meaningless for audio, so the switch dims in place (same
  // geometry, no layout jump) instead of disappearing.
  document.querySelectorAll<HTMLButtonElement>('[data-easy-format]').forEach((btn) => {
    const on = btn.dataset.easyFormat === selectedEasyFormat;
    btn.classList.toggle('is-selected', on);
    btn.setAttribute('aria-pressed', String(on));
    btn.disabled = isBusy || audioOnlySelected();
    btn.title = audioOnlySelected()
      ? 'Shape only applies to video'
      : `${btn.dataset.easyFormat === 'portrait' ? 'Portrait' : 'Landscape'} ${btn.dataset.easyFormat === 'portrait' ? '9:16' : '16:9'}`;
  });
  document.querySelectorAll<HTMLElement>('.easy-format-switch').forEach((el) => {
    el.classList.toggle('is-dimmed', audioOnlySelected());
  });

  // Add screen: thumbnails of what's in, big add tile handled by CSS order.
  const inviteFirstThumb = thumbnailInviteActive();
  easyAddGrid.innerHTML = clips
    .map(
      (c, i) => `
      <div class="easy-thumb-card${inviteFirstThumb && i === 0 ? ' is-invite' : ''}">
        <button type="button" class="easy-thumb-main" data-clip="${c.id}" title="Edit ${escapeHtml(c.name)}" aria-label="Edit ${escapeHtml(c.name)}">
          ${thumbHtml(c)}
          ${EDIT_BADGE}
          <span class="easy-thumb-order">${i + 1}</span>
          ${needsDecodeFix(c) ? `<span class="easy-thumb-audio-fix" title="${escapeHtml(decodeFixIssue(c))} — convert on this device so preview and export work">${needsAudioFix(c) ? audioFixBadgeLabel(c) : 'Convert'}</span>` : ''}
          ${audioOnlySelected() && !c.hasAudio ? '<span class="easy-thumb-audio-fix is-silent" title="This video has no sound; it will contribute silence">No sound</span>' : ''}
          <span class="easy-thumb-dur">${fmtDuration(clipTrimmedDuration(c))}</span>
        </button>
        <button type="button" class="easy-thumb-remove" data-remove="${i}" ${isBusy ? 'disabled' : ''} title="Remove" aria-label="Remove ${escapeHtml(c.name)}">${ICONS.close}</button>
      </div>`,
    )
    .join('');
  easyAddGrid.querySelectorAll<HTMLButtonElement>('.easy-thumb-main').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.clip;
      if (!id || isBusy) return;
      setEasyScreen('edit', false);
      focusClip(id);
    });
  });
  easyAddGrid.querySelectorAll<HTMLButtonElement>('.easy-thumb-remove').forEach((btn) => {
    btn.addEventListener('click', () => removeClip(Number(btn.dataset.remove)));
  });
  easyAddBtn.disabled = isBusy;
  easyAddBtn.classList.toggle('has-clips', clips.length > 0);
  easyAddTotal.hidden = clips.length === 0;
  easyAddTotal.innerHTML =
    clips.length === 0
      ? ''
      : `<svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5"/><path d="M10 6v4l2.5 2"/></svg><span>${clips.length} · ${fmtDuration(totalDur)}</span>`;
  addNextBtn.disabled = !ready;
  addNextHint.textContent =
    clips.length >= 1 ? '' : audioOnlySelected() ? 'Add audio or a video' : 'Add a video';
  addBackBtn.disabled = isBusy;

  // Edit screen.
  editNextBtn.disabled = !ready;
  editNextHint.textContent = clips.length >= 1 ? '' : 'Add a video';
  editBackBtn.disabled = isBusy;

  // Merge screen: stage + seeker + switches + back/Merge only.
  mergeBackBtn.disabled = isBusy;
  syncFinalPreview();
  if (currentUiMode === 'simple') {
    const mixLabel = mixBtn.querySelector('.mix-label');
    if (mixLabel) {
      mixLabel.textContent = audioOnlySelected()
        ? 'Make audio'
        : clips.length === 1
          ? 'Make my video'
          : 'Merge';
    }
  }
}

/**
 * Pointer drag-to-reorder from the grip handle — one code path for touch,
 * pen, and mouse (HTML5 drag never worked on touch). The grip is a
 * dedicated handle, so dragging starts immediately past a small threshold;
 * touch-action:none on the grip keeps the page from scrolling instead.
 * The dragged card lifts and follows the pointer, other cards glide into
 * the vacated slots, order badges update live, release commits through
 * the same path as the ↑ ↓ arrows. Escape / pointercancel restores.
 */
function bindReorderDrag(row: HTMLElement, index: number, isFocused: boolean): void {
  const grip = row.querySelector<HTMLElement>('.row-leading');
  if (!grip || clips.length < 2 || isFocused) return;

  grip.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    moveClip(index, e.key === 'ArrowUp' ? -1 : 1, true);
  });
  grip.addEventListener('contextmenu', (e) => e.preventDefault());

  grip.addEventListener('pointerdown', (down) => {
    if (
      !down.isPrimary ||
      down.button > 0 ||
      isBusy ||
      focusedClipId ||
      openTrimIds.size > 0 ||
      dragStartIndex !== null
    ) {
      return;
    }
    down.preventDefault();
    down.stopPropagation();

    const rows = Array.from(queueList.querySelectorAll<HTMLElement>('.clip-row'));
    if (rows.length !== clips.length || rows[index] !== row) return;
    const slots = rows.map((r) => {
      const rect = r.getBoundingClientRect();
      return {
        left: rect.left + window.scrollX,
        top: rect.top + window.scrollY,
        cx: rect.left + window.scrollX + rect.width / 2,
        cy: rect.top + window.scrollY + rect.height / 2,
      };
    });
    const badges = rows.map((r) => r.querySelector<HTMLElement>('.order-badge'));

    let active = false;
    let cancelled = false;
    let target = index;
    let lastClientX = down.clientX;
    let lastClientY = down.clientY;
    const startScrollX = window.scrollX;
    const startScrollY = window.scrollY;
    let rafId = 0;

    const applyTransforms = () => {
      const dx = lastClientX - down.clientX + (window.scrollX - startScrollX);
      const dy = lastClientY - down.clientY + (window.scrollY - startScrollY);
      row.style.transform = `translate(${dx}px, ${dy}px) scale(1.03)`;
      const nextTarget = reorderTargetIndex(
        slots.map((s) => ({ x: s.cx, y: s.cy })),
        { x: slots[index].cx + dx, y: slots[index].cy + dy },
        index,
      );
      if (nextTarget === target && active) return;
      target = nextTarget;
      const order = reorderVisualOrder(rows.length, index, target);
      order.forEach((original, pos) => {
        if (badges[original]) badges[original].textContent = String(pos + 1);
        if (original === index) return;
        const el = rows[original];
        el.style.transform = `translate(${slots[pos].left - slots[original].left}px, ${slots[pos].top - slots[original].top}px)`;
      });
    };

    const autoScroll = () => {
      if (!active || cancelled) return;
      const edge = 72;
      let step = 0;
      if (lastClientY < edge) step = -Math.ceil((edge - lastClientY) / 6);
      else if (lastClientY > window.innerHeight - edge) {
        step = Math.ceil((lastClientY - (window.innerHeight - edge)) / 6);
      }
      if (step !== 0) {
        window.scrollBy(0, step);
        // Force badge/slot recompute against the scrolled page.
        const keep = target;
        target = -1;
        applyTransforms();
        if (target === -1) target = keep;
      }
      rafId = requestAnimationFrame(autoScroll);
    };

    const cleanup = () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKey, true);
      dragStartIndex = null;
      document.body.classList.remove('is-reorder-dragging');
      rows.forEach((r, j) => {
        r.classList.remove('is-reorder-dragged', 'is-reorder-shifted');
        r.style.transform = '';
        r.style.zIndex = '';
        if (badges[j]) badges[j].textContent = String(j + 1);
      });
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !active) return;
      e.preventDefault();
      e.stopPropagation();
      cancelled = true;
      cleanup();
    };

    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== down.pointerId || cancelled) return;
      lastClientX = move.clientX;
      lastClientY = move.clientY;
      if (!active) {
        if (Math.hypot(move.clientX - down.clientX, move.clientY - down.clientY) < 6) return;
        active = true;
        dragStartIndex = index;
        document.body.classList.add('is-reorder-dragging');
        row.classList.add('is-reorder-dragged');
        row.style.zIndex = '30';
        rows.forEach((r, j) => {
          if (j !== index) r.classList.add('is-reorder-shifted');
        });
        window.addEventListener('keydown', onKey, true);
        rafId = requestAnimationFrame(autoScroll);
        target = -1; // force first slot assignment
      }
      applyTransforms();
    };

    const finish = (commit: boolean) => {
      grip.removeEventListener('pointermove', onMove);
      grip.removeEventListener('pointerup', onUp);
      grip.removeEventListener('pointercancel', onCancel);
      if (!active || cancelled) {
        cleanup();
        return;
      }
      const to = target;
      cleanup();
      if (commit) reorderClipTo(index, to);
    };
    const onUp = (up: PointerEvent) => {
      if (up.pointerId === down.pointerId) finish(true);
    };
    const onCancel = (cancel: PointerEvent) => {
      if (cancel.pointerId === down.pointerId) finish(false);
    };

    try {
      grip.setPointerCapture(down.pointerId);
    } catch {
      // Capture is an enhancement; move/up still fire on the grip in most browsers.
    }
    grip.addEventListener('pointermove', onMove);
    grip.addEventListener('pointerup', onUp);
    grip.addEventListener('pointercancel', onCancel);
  });
}

function renderQueue(): void {
  const wizardTotalDur = clips.reduce((acc, c) => acc + clipTrimmedDuration(c), 0);
  updateEasyWizard(wizardTotalDur);
  const totalDur = clips.reduce((acc, c) => acc + clipTrimmedDuration(c), 0);
  const totalSize = clips.reduce((acc, c) => acc + c.sizeBytes, 0);

  $<HTMLSpanElement>('statCount').textContent = String(clips.length);
  $<HTMLSpanElement>('statDuration').textContent = fmtDuration(totalDur);
  $<HTMLSpanElement>('statSize').textContent = fmtSize(totalSize);

  clearBtn.disabled = isBusy || clips.length === 0;
  mixBtn.disabled = isBusy || clips.length < 1;
  addIntroBtn.disabled = isBusy;
  batchBtn.disabled = isBusy;
  // Switching or deleting a profile mid-export would change the pins and name under the job.
  profileSelect.disabled = isBusy;
  newProfileBtn.disabled = isBusy;
  deleteProfileBtn.disabled = isBusy || profileState.active === DEFAULT_PROFILE;
  nameTemplateInput.disabled = isBusy;
  addVideosBtn.disabled = isBusy;
  addOutroBtn.disabled = isBusy;
  applyPinnedBtn.disabled = isBusy || (!pinnedSummary.intro && !pinnedSummary.outro);
  updateMatchLoudnessControl();
  setSegmentedDisabled(isBusy);
  updateEstimateUI();
  renderProfileBar();

  if (currentUiMode === 'simple') {
    const exact = activeExactResolution();
    const exactMatch = exact ? clipsMatchExactSize(clips, exact.width, exact.height) : false;
    if (clips.length < 1) {
      compatBanner.className = 'callout';
      compatBanner.innerHTML = `${ICONS.info}<div class="callout-body">Add a video</div>`;
    } else if (audioOnlySelected()) {
      compatBanner.className = 'callout ok';
      compatBanner.innerHTML = `${ICONS.check}<div class="callout-body">Ready — audio only</div>`;
    } else if (exactMatch && (compat?.canPacketCopy || (compat?.inbandVideoOk && compat?.audioMatches))) {
      compatBanner.className = 'callout ok';
      compatBanner.innerHTML = `${ICONS.check}<div class="callout-body">Ready — no quality loss</div>`;
    } else {
      compatBanner.className = 'callout ok';
      compatBanner.innerHTML = `${ICONS.check}<div class="callout-body">Ready</div>`;
    }
  } else if (clips.length < 1) {
    compatBanner.className = 'callout';
    compatBanner.innerHTML = `${ICONS.info}<div class="callout-body">Add a video to trim and export it on its own, or add an <strong>Intro</strong>, your <strong>Main</strong> video, and an <strong>Outro</strong> to join them.</div>`;
  } else if (audioOnlySelected()) {
    compatBanner.className = hasAnyAudio(clips) ? 'callout ok' : 'callout warn';
    compatBanner.innerHTML = hasAnyAudio(clips)
      ? `${ICONS.check}<div class="callout-body"><strong>Audio only.</strong> Just the sound of the trimmed sequence, re-encoded to ${selectedAudioFormat.toUpperCase()}${selectedAudioFormat === 'm4a' ? ' (OGG where AAC encoding is unavailable)' : ''}, with per-clip gain and loudness settings applied.</div>`
      : `${ICONS.warn}<div class="callout-body"><strong>These videos have no sound.</strong> Switch Output back to Video to export.</div>`;
  } else if (clips.length === 1) {
    compatBanner.className = 'callout ok';
    compatBanner.innerHTML = `${ICONS.check}<div class="callout-body"><strong>Single video ready.</strong> Trim it, adjust the audio, then export — or add more videos to join them.</div>`;
  } else if (compat?.canPacketCopy) {
    compatBanner.className = 'callout ok';
    compatBanner.innerHTML = `${ICONS.check}<div class="callout-body"><strong>All ${clips.length} clips match ${escapeHtml(compat.referenceName)}.</strong> Instant lossless packet copy is ready with zero re-encoding.</div>`;
  } else if (compat && !compat.canCopyVideo && inbandActive() && compat.inbandVideoOk && compat.audioMatches) {
    const via = selectedContainer === 'mkv' ? 'in-band headers' : 'avc3';
    compatBanner.className = 'callout ok';
    compatBanner.innerHTML = `${ICONS.check}<div class="callout-body"><strong>Lossless ${via} copy is ready for all ${clips.length} clips.</strong> Codec headers (SPS/PPS) differ from <em>${escapeHtml(compat.referenceName)}</em>, so each clip keeps its own headers with zero video re-encoding.</div>`;
  } else if (compat && (compat.canCopyVideo || (inbandActive() && compat.inbandVideoOk)) && !compat.audioMatches) {
    const details = compat.reasons.map((r) => `• ${escapeHtml(r)}`).join('<br>');
    const viaNote = !compat.canCopyVideo ? ` (${selectedContainer === 'mkv' ? 'in-band headers' : 'avc3'})` : '';
    compatBanner.className = 'callout warn';
    compatBanner.innerHTML = `${ICONS.warn}<div class="callout-body"><strong>Video stays lossless${viaNote}</strong>, while audio differs from <em>${escapeHtml(compat.referenceName)}</em>:<br>${details}<br>Use <strong>Auto</strong> to copy the video losslessly and re-encode only the audio, or convert mismatched short clips for pure Lossless mode.</div>`;
  } else if (compat && !inbandActive() && compat.inbandVideoOk) {
    const matchingCount = clips.length - compat.mismatchedIndices.length;
    const details = compat.reasons.map((r) => `• ${escapeHtml(r)}`).join('<br>');
    compatBanner.className = 'callout warn';
    compatBanner.innerHTML = `${ICONS.warn}<div class="callout-body"><strong>${matchingCount} of ${clips.length} clips match dominant profile</strong> (<em>${escapeHtml(compat.referenceName)}</em>):<br>${details}<br>Turn on <strong>In-band headers (avc3)</strong> to keep the video lossless, or export with hardware WebCodecs re-encoding.</div>`;
  } else if (compat) {
    const matchingCount = clips.length - compat.mismatchedIndices.length;
    const details = compat.reasons.map((r) => `• ${escapeHtml(r)}`).join('<br>');
    compatBanner.className = 'callout warn';
    compatBanner.innerHTML = `${ICONS.warn}<div class="callout-body"><strong>${matchingCount} of ${clips.length} clips match dominant profile</strong> (<em>${escapeHtml(compat.referenceName)}</em>):<br>${details}<br>You can convert mismatched short clips to match settings, or export with hardware WebCodecs re-encoding.</div>`;
  }

  // Dolby/undecodable clips kept as-is: say plainly whether they block the
  // current plan, instead of a misleading "Ready" or a raw codec error.
  const decodeFixClips = clips.filter(needsDecodeFix);
  if (decodeFixClips.length > 0 && compat) {
    const cfg = activeExportConfig();
    const blockers = decodeBlockersForPlan(clips, cfg.mode, compat, planOptions());
    if (blockers.length > 0) {
      const names = blockers.map((c) => escapeHtml(decodeFixIssue(c))).join('<br>');
      compatBanner.className = 'callout warn';
      compatBanner.innerHTML =
        `${ICONS.warn}<div class="callout-body"><strong>Audio needs converting first.</strong><br>${names}<br>` +
        `Tap the <strong>${audioFixBadgeLabel(blockers[0])} · Fix</strong> badge on the clip, or press ` +
        `${currentUiMode === 'simple' ? (audioOnlySelected() ? 'Make audio' : 'Merge') : 'Mix'} and convert then — the video stays untouched.</div>`;
    }
  }

  if (clips.length === 0) {
    queueList.className = 'queue is-empty';
    queueList.innerHTML = `
      <div class="empty-state">
        ${ICONS.film}
        <div class="empty-title">${currentUiMode === 'simple' ? 'Drop your videos here' : 'Drop videos to assemble your sequence'}</div>
        <div class="empty-sub">${currentUiMode === 'simple'
          ? 'For example an intro, your main video, and an outro — even a 2-hour video is fine. Everything stays on this device.'
          : 'Add an intro, a 2-hour main video, and an outro. Files stay local and stream directly to disk.'}</div>
        <button type="button" class="btn-primary empty-choose-btn" id="emptyChooseBtn" ${isBusy ? 'disabled' : ''}>Choose videos</button>
        <div class="empty-hint">or drag &amp; drop them anywhere on this page</div>
      </div>
    `;
    queueList.querySelector<HTMLButtonElement>('#emptyChooseBtn')?.addEventListener('click', () => {
      void openPicker('append');
    });
    return;
  }

  queueList.className = 'queue';
  const refIdx = compat ? compat.referenceIndex : -1;
  const mismatched = new Set(compat ? compat.mismatchedIndices : []);

  queueList.innerHTML = '';
  const inviteFirstThumb = currentUiMode === 'simple' && thumbnailInviteActive();
  openTimelines.clear();
  openCaptionEditors.clear();
  clipRowEls.clear();
  clips.forEach((c, i) => {
    const row = document.createElement('div');
    row.className = 'clip-row';
    clipRowEls.set(c.id, row);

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
    // Always rendered, toggled in place: a tag appearing mid-trim must not
    // change the header height and shove the editor down.
    tags += `<span class="tag tag-diff tag-trimmed${trimmed ? '' : ' is-hidden'}">Trimmed</span>`;
    if (isAlreadyNormalized && mismatched.has(i) && currentUiMode === 'advanced') {
      tags += '<span class="tag tag-intro">Normalized</span>';
    } else if (mismatched.has(i) && currentUiMode === 'advanced') {
      const clipInbandOk = Boolean(inbandActive() && refClip && !inbandMismatch(refClip, c));
      const inbandTag = selectedContainer === 'mkv' ? 'in-band' : 'avc3';
      for (const d of diffs) {
        if (clipInbandOk && d === 'SPS/PPS') {
          tags += `<span class="tag tag-intro" title="Copied losslessly with in-band headers">SPS/PPS · ${inbandTag}</span>`;
        } else {
          tags += `<span class="tag tag-diff">${d}</span>`;
        }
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
    const gainDb = c.audioGainDb ?? 0;
    const isMuted = Boolean(c.audioMuted);
    const hasGain = c.hasAudio && (isMuted || Math.abs(gainDb) >= 0.05);
    if (c.hasAudio) {
      tags += `<span class="tag tag-intro tag-gain${hasGain ? '' : ' is-hidden'}">${formatGainDb(gainDb, isMuted)}</span>`;
    }
    const cueCount = c.captions?.length ?? 0;
    if (cueCount > 0) {
      tags += `<button type="button" class="tag tag-cc clip-cc-badge" title="View or edit ${cueCount} captions">CC · ${cueCount}</button>`;
    }
    if (needsDecodeFix(c)) {
      const issue = needsAudioFix(c)
        ? `${friendlyAudioCodecName(c.audioCodec, c.audioCodecString)} audio this browser can't decode`
        : `Video this browser can't decode`;
      tags += `<button type="button" class="tag tag-audio-fix clip-audio-fix-btn" ${isBusy ? 'disabled' : ''} title="${escapeHtml(issue)}. Convert on this device so preview, captions and re-encoding work. Lossless joining with matching clips still works without converting." aria-label="Convert ${escapeHtml(c.name)} so this browser can decode it">${needsAudioFix(c) ? `${audioFixBadgeLabel(c)} · Fix` : 'Convert'}</button>`;
    }

    const cfgMode = activeExportConfig().mode;
    /**
     * One aligned audio row, FCP-inspector style: speaker (mute) · slider ·
     * fixed-width dB readout · reserved peak slot · reset pill. The drawer
     * version drops the play button (the transport bar owns playback) and
     * the "Gain" word (the speaker icon says it).
     */
    const makeGainRow = (inDrawer: boolean, inRail = false) =>
      c.hasAudio
        ? `
        <div class="clip-gain-row${inDrawer ? ' is-drawer' : ''}${inRail ? ' is-rail' : ''}${cfgMode === 'copy' ? ' is-ignored' : ''}">
          ${inDrawer ? '' : `<button type="button" class="clip-play-btn" ${isBusy ? 'disabled' : ''} title="Preview clip audio with gain" aria-label="Preview clip audio with gain">${ICONS.play}</button>`}
          <button type="button" class="clip-mute-btn${isMuted ? ' is-muted' : ''}" ${isBusy ? 'disabled' : ''} title="${isMuted ? 'Unmute clip audio' : 'Mute clip audio'}" aria-label="${isMuted ? 'Unmute clip audio' : 'Mute clip audio'}" aria-pressed="${isMuted}">
            ${isMuted ? ICONS.volumeMuted : ICONS.volume}
          </button>
          ${inDrawer ? '' : '<span class="clip-gain-label">Gain</span>'}
          <input type="range" class="clip-gain-slider" min="${MIN_GAIN_DB}" max="${MAX_GAIN_DB}" step="0.5" value="${gainDb}" ${isBusy || isMuted ? 'disabled' : ''}${inRail ? ' orient="vertical" aria-orientation="vertical"' : ''} aria-label="Audio volume for ${escapeHtml(c.name)} (dB)" />
          <span class="clip-gain-val">${formatGainDb(gainDb, isMuted)}</span>
          <span class="clip-clipping-badge" title="Audio peaks exceed 0 dBFS — lower the volume to avoid clipping">Peak</span>
          <button type="button" class="clip-gain-reset" ${isBusy || !hasGain ? 'disabled' : ''} title="Reset audio volume to 0 dB">0 dB</button>
          <span class="clip-gain-note" title="Switch to Auto mode to apply per-clip volume while keeping video lossless">${cfgMode === 'copy' && hasGain ? 'Ignored in Lossless' : ''}</span>
          <span class="clip-preview-err"></span>
        </div>`
        : '';

    /** Gain/mute changes patch the row in place — never a queue re-render. */
    const bindGainRow = (host: HTMLElement) => {
      const playBtn = host.querySelector<HTMLButtonElement>('.clip-play-btn');
      const muteBtn = host.querySelector<HTMLButtonElement>('.clip-mute-btn');
      const gainSlider = host.querySelector<HTMLInputElement>('.clip-gain-slider');
      const gainValEl = host.querySelector<HTMLSpanElement>('.clip-gain-val');
      const gainResetBtn = host.querySelector<HTMLButtonElement>('.clip-gain-reset');
      const gainNoteEl = host.querySelector<HTMLSpanElement>('.clip-gain-note');

      const syncGainRow = () => {
        const muted = Boolean(c.audioMuted);
        const db = c.audioGainDb ?? 0;
        const adjusted = c.hasAudio && (muted || Math.abs(db) >= 0.05);
        if (muteBtn) {
          muteBtn.classList.toggle('is-muted', muted);
          muteBtn.innerHTML = muted ? ICONS.volumeMuted : ICONS.volume;
          muteBtn.title = muted ? 'Unmute clip audio' : 'Mute clip audio';
          muteBtn.setAttribute('aria-label', muteBtn.title);
          muteBtn.setAttribute('aria-pressed', String(muted));
        }
        if (gainSlider) {
          gainSlider.disabled = isBusy || muted;
          if (document.activeElement !== gainSlider) gainSlider.value = String(db);
        }
        if (gainValEl) gainValEl.textContent = formatGainDb(db, muted);
        if (gainResetBtn) {
          gainResetBtn.disabled = isBusy || !adjusted;
          if (document.activeElement === gainResetBtn && gainResetBtn.disabled) {
            muteBtn?.focus({ preventScroll: true });
          }
        }
        if (gainNoteEl) {
          gainNoteEl.textContent =
            activeExportConfig().mode === 'copy' && adjusted ? 'Ignored in Lossless' : '';
        }
        const gainTag = row.querySelector<HTMLElement>('.tag-gain');
        if (gainTag) {
          gainTag.textContent = formatGainDb(db, muted);
          gainTag.classList.toggle('is-hidden', !adjusted);
        }
        audioPreview.setLiveGain(c);
        updateModeDescription();
        updateEstimateUI();
        onQueueChanged();
      };

      playBtn?.addEventListener('click', () => {
        if (isBusy) return;
        const startAt = frameTimes.get(c.id) ?? getRanges(c)[0].start;
        void audioPreview.togglePlay(c, startAt);
      });

      muteBtn?.addEventListener('click', () => {
        if (isBusy) return;
        c.audioMuted = !c.audioMuted;
        syncGainRow();
      });

      gainSlider?.addEventListener('input', () => {
        const nextDb = Number(gainSlider.value);
        c.audioGainDb = Math.abs(nextDb) < 0.05 ? undefined : nextDb;
        syncGainRow();
      });

      gainResetBtn?.addEventListener('click', () => {
        if (isBusy) return;
        c.audioGainDb = undefined;
        c.audioMuted = undefined;
        syncGainRow();
      });
    };

    // Advanced shows the compact gain row inline; once the editor opens, the
    // audio row moves inside it (one row, never two).
    const showInlineGain = currentUiMode === 'advanced' && !trimOpen;
    const trimActive = trimOpen || trimmed || (currentUiMode === 'simple' && hasGain);

    const isFocused = currentUiMode === 'simple' && focusedClipId === c.id;
    row.classList.toggle('is-focused', isFocused);
    row.innerHTML = `
      <div class="row-leading" ${clips.length > 1 && !isFocused ? `tabindex="0" role="button" aria-label="Reorder clip ${i + 1} of ${clips.length}. Drag, or press arrow keys." title="Drag to reorder"` : 'aria-hidden="true"'}>
        ${ICONS.grip}
        <span class="order-badge">${i + 1}</span>
      </div>
      <button type="button" class="clip-thumb-btn easy-only${inviteFirstThumb && i === 0 && !isFocused ? ' is-invite' : ''}" ${isBusy ? 'disabled' : ''} title="Edit ${escapeHtml(c.name)}" aria-label="Edit ${escapeHtml(c.name)}">
        ${thumbHtml(c)}
        ${EDIT_BADGE}
        <span class="easy-thumb-dur">${durSpec}</span>
        ${trimmed ? '<span class="easy-thumb-trimmed" title="Trimmed"><svg class="sf" viewBox="0 0 20 20" aria-hidden="true"><circle cx="6" cy="6.5" r="2.2"/><circle cx="6" cy="13.5" r="2.2"/><path d="M8 7.5 16 14M8 12.5 16 6"/></svg></span>' : ''}
      </button>
      <div class="clip-body">
        <div class="clip-title-line">
          <span class="clip-name"></span>
          ${tags}
        </div>
        <div class="clip-specs">
          <span class="clip-spec-dur">${durSpec}</span>
          <span>${c.width && c.height ? `${c.width}×${c.height}` : '♪ Audio'}</span>
          <span class="adv-only">${codecTxt}${c.fps ? ` · ${c.fps} fps` : ''}</span>
          <span class="adv-only">${audioTxt}</span>
          <span>${fmtSize(c.sizeBytes)}</span>
        </div>
        ${showInlineGain ? makeGainRow(false) : ''}
      </div>
      <div class="row-controls">
        ${currentUiMode === 'advanced' ? matchButtonHtml : ''}
        ${currentUiMode === 'advanced' ? pinButtonHtml : ''}
        ${isFocused
          ? ''
          : `<button type="button" class="row-icon-btn trim-btn ${trimActive ? 'is-active' : ''}" ${isBusy ? 'disabled' : ''} title="Trim, audio &amp; captions" aria-label="Trim, audio and captions">${ICONS.scissors}</button>`}
        <span class="reorder-pill" role="group" aria-label="Reorder">
          <button type="button" class="row-icon-btn up-btn" ${i === 0 || isBusy ? 'disabled' : ''} title="Move up" aria-label="Move up">${ICONS.up}</button>
          <button type="button" class="row-icon-btn down-btn" ${i === clips.length - 1 || isBusy ? 'disabled' : ''} title="Move down" aria-label="Move down">${ICONS.down}</button>
        </span>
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

    if (showInlineGain) bindGainRow(row);

    const toggleTrimDrawer = () => {
      if (isBusy) return;
      if (openTrimIds.has(c.id)) {
        openTrimIds.delete(c.id);
        if (audioPreview.getState().clipId === c.id) audioPreview.stop();
      } else {
        openTrimIds.add(c.id);
      }
      renderQueue();
    };
    row.querySelector('.trim-btn')?.addEventListener('click', () => {
      if (currentUiMode === 'simple') focusClip(c.id);
      else toggleTrimDrawer();
    });
    row.querySelector('.clip-thumb-btn')?.addEventListener('click', () => {
      if (currentUiMode === 'simple' && !isFocused) focusClip(c.id);
    });
    row.querySelector('.easy-done-btn')?.addEventListener('click', unfocusClip);
    if (currentUiMode === 'simple' && !isFocused) {
      row.querySelector('.clip-body')?.addEventListener('click', () => focusClip(c.id));
    }
    row.querySelector('.clip-cc-badge')?.addEventListener('click', toggleTrimDrawer);
    row.querySelector('.clip-audio-fix-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      void offerDecodeFixInQueue([c], 'manual');
    });

    row.querySelector('.up-btn')?.addEventListener('click', () => moveClip(i, -1));
    row.querySelector('.down-btn')?.addEventListener('click', () => moveClip(i, 1));
    row.querySelector('.rm-btn')?.addEventListener('click', () => removeClip(i));
    bindReorderDrag(row, i, isFocused);

    if (trimOpen) {
      /*
       * Final Cut Pro-style editor, one column, fixed geometry:
       * header (Easy) -> viewer -> transport -> timeline -> status ->
       * audio -> exact ranges (Advanced) -> footer. Every trim/gain change
       * patches this DOM in place; the queue is never re-rendered while the
       * editor is open, so the window cannot jump, resize, or lose focus.
       */
      const drawer = document.createElement('div');
      drawer.className = 'trim-drawer';
      const ranges = getRanges(c);
      const dis = isBusy ? 'disabled' : '';
      const snapped = losslessStartsFor(c);
      const previewAt = frameTimes.get(c.id) ?? ranges[0].start;
      const aspect = c.width && c.height ? c.width / c.height : 16 / 9;
      const cachedThumb = thumbCache.get(c.id);
      const filmstripUrl = typeof cachedThumb === 'string' ? cachedThumb : null;

      const headHtml = isFocused
        ? `<div class="editor-head">
             <span class="editor-title" title="${escapeHtml(c.name)}">${escapeHtml(c.name)}</span>
             ${formatSwitchHtml()}
             <button type="button" class="easy-done-btn" ${dis} title="Done editing">${ICONS.checkMark}<span>Done</span></button>
           </div>`
        : '';
      const isAudioClip = !c.width && !c.height;
      const stageHtml = `
          <div class="trim-preview-stage${isAudioClip ? ' is-audio-clip' : ''}" style="--clip-aspect: ${aspect}; aspect-ratio: ${aspect};">
            <div class="trim-poster">${thumbHtml(c)}${isAudioClip ? '<span class="easy-preview-bars editor-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>' : ''}</div>
            <button type="button" class="trim-preview-big" ${dis} title="Play preview" aria-label="Play preview">${ICONS.play}</button>
            <span class="trim-preview-err" role="alert"></span>
          </div>`;
      const transportHtml = `
          <div class="trim-transport">
            <span class="trim-transport-side" aria-hidden="true"></span>
            <div class="trim-transport-btns">
              <button type="button" class="trim-transport-btn trim-skip-start" ${dis} title="Go to start of kept video" aria-label="Go to start of kept video">${ICONS.skipStart}</button>
              <button type="button" class="trim-transport-btn trim-preview-play" ${dis} title="Play preview" aria-label="Play preview">${ICONS.play}</button>
              <button type="button" class="trim-transport-btn trim-skip-end" ${dis} title="Go to end of kept video" aria-label="Go to end of kept video">${ICONS.skipEnd}</button>
            </div>
            <span class="trim-preview-time">${fmtTimestampInput(previewAt)} / ${fmtTimestampInput(c.durationSec)}</span>
          </div>`;
      const volumeHtml = !showInlineGain
        ? c.hasAudio
          ? makeGainRow(true, isFocused)
          : `<div class="clip-gain-row is-drawer${isFocused ? ' is-rail' : ''} is-silent"><span class="clip-mute-btn is-muted" aria-hidden="true">${ICONS.volumeMuted}</span><span class="clip-gain-silent">No audio</span></div>`
        : '';
      const actionsHtml = `
        <div class="trim-actions">
          <button type="button" class="trim-add-btn" title="Keep another part of this clip">${ICONS.plus}<span>Part</span></button>
          <span class="trim-summary">${ICONS.scissors}<span class="trim-summary-text"></span></span>
          <button type="button" class="trim-reset-btn" title="Reset trim to the whole video">${ICONS.reset}<span>Reset</span></button>
        </div>`;
      const tailHtml = `
        <p class="trim-preview-note adv-only">Source preview. Lossless export may start at an earlier keyframe, and fades or final encoding can differ.</p>
        <div class="trim-frame adv-only">
          <label class="trim-field">
            <span>Frame at</span>
            <input type="text" class="trim-input trim-frame-input" value="${fmtTimestampInput(previewAt)}" />
          </label>
          <button type="button" class="trim-frame-btn" data-format="jpeg" title="Save this frame as a JPG thumbnail">Save JPG</button>
          <button type="button" class="trim-frame-btn" data-format="png" title="Save this frame as a lossless PNG">Save PNG</button>
          <span class="trim-frame-status" role="status"></span>
        </div>`;
      /*
       * Easy focused editor is a viewport-fitted grid (see styles.css):
       * header / viewer + side volume rail / transport / timeline / status,
       * with the rail carrying volume + Keeping/+Part/Reset on desktop and
       * collapsing to a slim vertical volume rail + bottom actions on mobile
       * (display:contents re-places the same nodes, nothing is duplicated).
       * Advanced keeps the classic scrolling column.
       */
      drawer.innerHTML = isFocused
        ? `${headHtml}
        <div class="editor-main">
          <div class="trim-preview">${stageHtml}</div>
          <aside class="editor-rail" aria-label="Volume and clip actions">
            ${volumeHtml}
            ${actionsHtml}
          </aside>
        </div>
        ${transportHtml}
        <div class="trim-timeline-slot"></div>
        <div class="trim-status" role="status"></div>
        <div class="trim-ranges"></div>
        ${tailHtml}`
        : `${headHtml}
        <div class="trim-preview">${stageHtml}${transportHtml}</div>
        <div class="trim-timeline-slot"></div>
        <div class="trim-status" role="status"></div>
        ${volumeHtml}
        <div class="trim-ranges"></div>
        ${actionsHtml}
        ${tailHtml}`;
      if (!showInlineGain && c.hasAudio) bindGainRow(drawer);
      drawer.querySelector('.easy-done-btn')?.addEventListener('click', unfocusClip);

      const summaryTextEl = drawer.querySelector('.trim-summary-text') as HTMLSpanElement;
      const addPartBtn = drawer.querySelector('.trim-add-btn') as HTMLButtonElement;
      const resetBtn = drawer.querySelector('.trim-reset-btn') as HTMLButtonElement;
      const rangesHost = drawer.querySelector('.trim-ranges') as HTMLDivElement;
      const timecodeEl = drawer.querySelector('.trim-preview-time') as HTMLSpanElement;
      const frameInput = drawer.querySelector('.trim-frame-input') as HTMLInputElement;
      const frameStatus = drawer.querySelector('.trim-frame-status') as HTMLSpanElement;

      const summaryText = (rs: typeof ranges) => {
        const kept = rs.reduce((acc, r) => acc + Math.max(0, r.end - r.start), 0);
        // Easy rail/footer is narrow: short form there, full sentence in Advanced.
        return isFocused
          ? `${fmtDuration(kept)} / ${fmtDuration(c.durationSec)}${rs.length > 1 ? ` · ${rs.length} parts` : ''}`
          : `Keeping ${fmtDuration(kept)} of ${fmtDuration(c.durationSec)}${rs.length > 1 ? ` · ${rs.length} parts` : ''}`;
      };

      /** Exact Start/End fields (Advanced). Rebuilt only on structural changes. */
      const buildRangeRows = () => {
        const current = getRanges(c);
        rangesHost.innerHTML = current
          .map(
            (r, k) => `
          <div class="trim-range" data-range="${k}">
            <span class="trim-range-label">Part ${k + 1}</span>
            <label class="trim-field">
              <span>Start</span>
              <input type="text" class="trim-input trim-start-input" value="${fmtTimestampInput(r.start)}" ${dis} aria-label="Part ${k + 1} start" />
            </label>
            <label class="trim-field">
              <span>End</span>
              <input type="text" class="trim-input trim-end-input" value="${fmtTimestampInput(r.end)}" ${dis} aria-label="Part ${k + 1} end" />
            </label>
            ${
              current.length > 1
                ? `<button type="button" class="row-icon-btn trim-range-remove" ${dis} title="Remove part ${k + 1}" aria-label="Remove part ${k + 1}">${ICONS.close}</button>`
                : '<span class="trim-range-spacer" aria-hidden="true"></span>'
            }
          </div>`,
          )
          .join('');
        rangesHost.querySelectorAll<HTMLInputElement>('.trim-input').forEach((input) => {
          input.addEventListener('keydown', (ev) => {
            if (ev.key === 'Enter') {
              ev.preventDefault();
              commitFromInputs();
              input.blur();
            }
          });
        });
        rangesHost.querySelectorAll<HTMLButtonElement>('.trim-range-remove').forEach((btn) => {
          btn.addEventListener('click', () => {
            const k = Number((btn.closest('.trim-range') as HTMLElement).dataset.range);
            applyRanges(
              getRanges(c).filter((_, idx) => idx !== k),
              { structural: true },
            );
          });
        });
      };

      /**
       * Refresh everything around the editor after a trim change, in place:
       * summary, buttons, row specs/tags, plan/estimate, Easy totals, session.
       * No queue re-render — scroll, focus and geometry stay exactly put.
       */
      const refreshTrimChrome = (initial = false) => {
        const current = getRanges(c);
        summaryTextEl.textContent = summaryText(current);
        addPartBtn.disabled = isBusy || suggestNextRange(c) === null;
        resetBtn.disabled = isBusy || !isClipTrimmed(c);
        // A button disabling itself under focus drops focus to <body> and
        // the browser may scroll; hand focus to a stable neighbor instead.
        if (document.activeElement === addPartBtn && addPartBtn.disabled) {
          resetBtn.focus({ preventScroll: true });
        } else if (document.activeElement === resetBtn && resetBtn.disabled) {
          addPartBtn.focus({ preventScroll: true });
        }
        const kept = clipTrimmedDuration(c);
        const durText = isClipTrimmed(c)
          ? `${fmtDuration(kept)} / ${fmtDuration(c.durationSec)}`
          : fmtDuration(c.durationSec);
        const specDur = row.querySelector('.clip-spec-dur');
        if (specDur) specDur.textContent = durText;
        const thumbDur = row.querySelector('.clip-thumb-btn .easy-thumb-dur');
        if (thumbDur) thumbDur.textContent = durText;
        row.querySelector('.tag-trimmed')?.classList.toggle('is-hidden', !isClipTrimmed(c));
        const trimBtn = row.querySelector('.trim-btn');
        trimBtn?.classList.toggle('is-active', trimOpen || isClipTrimmed(c));
        if (!initial) {
          compat = clips.length > 0 ? analyzeCompatibility(clips) : null;
          updateModeDescription();
          updateEstimateUI();
          updateEasyWizard(clips.reduce((acc, clip) => acc + clipTrimmedDuration(clip), 0));
          onQueueChanged();
        }
        // Keyframe snap for the new ranges: cached value now, async patch later.
        updateTrimStatus(c, losslessStartsFor(c));
      };

      let timeline: TrimTimelineHandle;
      const applyRanges = (
        next: typeof ranges,
        opts: { structural?: boolean; fromTimeline?: boolean } = {},
      ) => {
        setRanges(c, next);
        audioPreview.updateClipRanges(c);
        if (!opts.fromTimeline) timeline.setRanges(getRanges(c));
        if (opts.structural) {
          const focusWasInRanges = rangesHost.contains(document.activeElement);
          buildRangeRows();
          if (focusWasInRanges) addPartBtn.focus({ preventScroll: true });
        }
        else {
          // Sync exact fields without rebuilding them (focus stays put).
          const current = getRanges(c);
          rangesHost.querySelectorAll<HTMLDivElement>('.trim-range').forEach((el, k) => {
            const startInput = el.querySelector<HTMLInputElement>('.trim-start-input');
            const endInput = el.querySelector<HTMLInputElement>('.trim-end-input');
            if (startInput && current[k]) {
              startInput.value = fmtTimestampInput(current[k].start);
              startInput.defaultValue = startInput.value;
            }
            if (endInput && current[k]) {
              endInput.value = fmtTimestampInput(current[k].end);
              endInput.defaultValue = endInput.value;
            }
          });
        }
        refreshTrimChrome();
      };

      const commitFromInputs = () => {
        const current = getRanges(c);
        const next = Array.from(rangesHost.querySelectorAll<HTMLDivElement>('.trim-range')).map(
          (el, k) => {
            const startInput = el.querySelector('.trim-start-input') as HTMLInputElement;
            const endInput = el.querySelector('.trim-end-input') as HTMLInputElement;
            const start = parseTimestampInput(startInput.value, current[k]?.start ?? 0);
            const end = parseTimestampInput(endInput.value, current[k]?.end ?? c.durationSec);
            return { start, end: Math.max(end, start + 0.1) };
          },
        );
        if (next.length) applyRanges(next);
      };

      // Commit when focus leaves the exact fields (or on Enter), not on every
      // field's change event: re-rendering between Start and End steals focus.
      rangesHost.addEventListener('focusout', (ev) => {
        const next = ev.relatedTarget as Node | null;
        if (next && rangesHost.contains(next)) return;
        const edited = Array.from(rangesHost.querySelectorAll<HTMLInputElement>('.trim-input')).some(
          (el) => el.value !== el.defaultValue,
        );
        if (edited) commitFromInputs();
      });

      addPartBtn.addEventListener('click', () => {
        const extra = suggestNextRange(c);
        if (!extra) return;
        applyRanges([...getRanges(c), extra], { structural: true });
      });

      resetBtn.addEventListener('click', () => {
        applyRanges([{ start: 0, end: c.durationSec }], { structural: true });
      });

      /** Move playhead + timecode + preview frame together, layout untouched. */
      let lastSeekAt = 0;
      const showFrameAt = (t: number, seekPreview = true) => {
        const clamped = clampFrameTime(c, t);
        frameTimes.set(c.id, clamped);
        timeline?.setFrameTime(clamped);
        timecodeEl.textContent = `${fmtTimestampInput(clamped)} / ${fmtTimestampInput(c.durationSec)}`;
        if (document.activeElement !== frameInput) frameInput.value = fmtTimestampInput(clamped);
        if (seekPreview) {
          const now = performance.now();
          if (now - lastSeekAt > 70) {
            lastSeekAt = now;
            audioPreview.seek(c.id, clamped);
          }
        }
        return clamped;
      };

      const togglePreview = () => {
        if (isBusy) return;
        const startAt = frameTimes.get(c.id) ?? getRanges(c)[0].start;
        void audioPreview.togglePlay(c, startAt);
      };
      drawer.querySelector('.trim-preview-big')?.addEventListener('click', togglePreview);
      drawer.querySelector('.trim-preview-stage')?.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement).closest('.trim-preview-big')) return;
        togglePreview();
      });
      drawer.querySelector('.trim-preview-play')?.addEventListener('click', togglePreview);
      drawer.querySelector('.trim-skip-start')?.addEventListener('click', () => {
        showFrameAt(getRanges(c)[0].start);
      });
      drawer.querySelector('.trim-skip-end')?.addEventListener('click', () => {
        const current = getRanges(c);
        showFrameAt(current[current.length - 1].end);
      });

      timeline = createTrimTimeline({
        durationSec: c.durationSec,
        ranges,
        snappedStarts: snapped,
        frameTime: previewAt,
        disabled: isBusy,
        filmstripUrl,
        onLiveChange: (next, changedIndex, edge) => {
          // Trimming takes over the viewer: pause playback so the playhead
          // and timecode follow the dragged edge, not the playing clock.
          const ps = audioPreview.getState();
          if (ps.clipId === c.id && ps.status === 'playing') audioPreview.pause();
          summaryTextEl.textContent = summaryText(next);
          const rangeEl = rangesHost.querySelectorAll<HTMLDivElement>('.trim-range')[changedIndex];
          const targetInput = rangeEl?.querySelector<HTMLInputElement>(
            edge === 'start' ? '.trim-start-input' : '.trim-end-input',
          );
          if (targetInput) targetInput.value = fmtTimestampInput(next[changedIndex][edge]);
          // The viewer follows the edge being dragged, like FCP trimming.
          showFrameAt(next[changedIndex][edge]);
        },
        onCommit: (next) => {
          applyRanges(next, { fromTimeline: true });
        },
        onFrameTimeChange: (t) => {
          showFrameAt(t);
          openCaptionEditors.get(c.id)?.highlightTime(clampFrameTime(c, t));
        },
      });
      openTimelines.set(c.id, timeline);
      drawer.querySelector('.trim-timeline-slot')?.appendChild(timeline.element);
      buildRangeRows();
      refreshTrimChrome(true);

      frameInput.addEventListener('change', () => {
        showFrameAt(parseTimestampInput(frameInput.value, getRanges(c)[0].start));
      });
      frameInput.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          (drawer.querySelector('.trim-frame-btn') as HTMLButtonElement).click();
        }
      });
      drawer.querySelectorAll<HTMLButtonElement>('.trim-frame-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const t = clampFrameTime(c, parseTimestampInput(frameInput.value, getRanges(c)[0].start));
          frameTimes.set(c.id, t);
          frameInput.value = fmtTimestampInput(t);
          void saveFrame(c, t, btn.dataset.format === 'png' ? 'png' : 'jpeg', frameStatus);
        });
      });

      // Captions are an Advanced tool; Easy stays viewer/trim/audio/Done.
      if (currentUiMode === 'advanced') {
        const captionEditor = mountCaptionEditor(drawer, c, {
          isBusy,
          activeJob: activeCaptionJob,
          errorForClip: captionErrors.get(c.id) ?? null,
          selectedModelId: selectedCaptionModel,
          onModelChange: (modelId) => {
            selectedCaptionModel = modelId;
            try {
              localStorage.setItem(CAPTION_MODEL_KEY, modelId);
            } catch {
              // storage unavailable
            }
          },
          onGenerate: (targetClip) => {
            void startCaptionGeneration(targetClip);
          },
          onCancelGenerate: () => {
            captionAbort?.abort();
          },
          onFixAudio: (targetClip) => {
            void offerDecodeFixInQueue([targetClip], 'captions');
          },
          onRefresh: () => {
            recomputeAndRender();
          },
          onInlineChange: () => {
            onQueueChanged();
            updateEmbedCaptionsControl();
          },
          onSeek: (targetClip, timeSec) => {
            const clamped = showFrameAt(timeSec);
            openCaptionEditors.get(targetClip.id)?.highlightTime(clamped);
          },
          getCursorSec: () => frameTimes.get(c.id) ?? getRanges(c)[0].start,
        });
        openCaptionEditors.set(c.id, captionEditor);
      }

      row.appendChild(drawer);
    }

    queueList.appendChild(row);
  });
  syncPlaybackUI(audioPreview.getState());
}

const MATCH_LOUDNESS_KEY = 'cj-match-loudness';
function readMatchLoudnessPref(): boolean {
  try {
    return localStorage.getItem(MATCH_LOUDNESS_KEY) === '1';
  } catch {
    return false;
  }
}
matchLoudnessInput.checked = readMatchLoudnessPref();

const FADE_KEY = 'cj-fade-sec';
let selectedFade = 0;
try {
  const v = Number(localStorage.getItem(FADE_KEY));
  if ([0, 0.5, 1].includes(v)) selectedFade = v;
} catch {
  // keep default
}

const INBAND_KEY = 'cj-inband-headers';
try {
  inbandHeadersInput.checked = localStorage.getItem(INBAND_KEY) !== '0';
} catch {
  inbandHeadersInput.checked = true;
}

/**
 * In-band headers (avc3) only activate when H.264 clips differ solely in SPS/PPS or level;
 * matching clips always emit standard avc1. Enabled by default unless the user opts out.
 */
function inbandActive(): boolean {
  return inbandHeadersInput.checked;
}

inbandHeadersInput.addEventListener('change', () => {
  try {
    localStorage.setItem(INBAND_KEY, inbandHeadersInput.checked ? '1' : '0');
  } catch {
    // not remembered
  }
  snapCache.clear();
  updateModeDescription();
  renderQueue();
  updateEstimateUI();
});

function updateInbandControl(): void {
  inbandHeadersInput.disabled = isBusy;
  const name = selectedContainer === 'mkv' ? 'MKV with in-band SPS/PPS' : 'MP4 with avc3';
  inbandHeadersHint.textContent = `Keeps the video lossless when a re-encoded intro or outro differs from the main video only in its codec headers (${name}). Plays in Chrome, VLC, mpv and YouTube, but Safari, QuickTime and some TV players may not play it.`;
}

const EMBED_CAPTIONS_KEY = 'cj-embed-captions';
try {
  embedCaptionsInput.checked = localStorage.getItem(EMBED_CAPTIONS_KEY) !== '0';
} catch {
  embedCaptionsInput.checked = true;
}

embedCaptionsInput.addEventListener('change', () => {
  try {
    localStorage.setItem(EMBED_CAPTIONS_KEY, embedCaptionsInput.checked ? '1' : '0');
  } catch {
    // not remembered
  }
});

function updateEmbedCaptionsControl(): void {
  embedCaptionsInput.disabled = isBusy;
  const hasCaps = hasAnyMixCaptions(clips);
  embedCaptionsHint.textContent = hasCaps
    ? 'Includes soft WebVTT closed captions in the exported MP4/MKV without re-encoding video or audio.'
    : 'Add or auto-generate captions inside any clip’s Trim drawer to embed a soft WebVTT subtitle track.';
}

function planOptions(cfg: AdvancedExportState = activeExportConfig()): PlanOptions {
  const exact =
    cfg.forceExactResolution && !cfg.audioOnly
      ? (exactResolutionForTarget(cfg.targetResolution) ??
        easyQualityDimensions(selectedEasyFormat, effectiveQualityTier()))
      : undefined;
  return {
    matchLoudness: cfg.matchLoudness,
    audioGain: cfg.mode !== 'copy' && hasCustomAudioGain(clips),
    fadeSec: cfg.fadeSec,
    inbandHeaders: cfg.inbandHeaders,
    container: cfg.container,
    audioOnly: cfg.audioOnly,
    audioFormat: cfg.audioFormat,
    exactResolution: exact
      ? { ...exact, allClipsMatch: clipsMatchExactSize(clips, exact.width, exact.height) }
      : undefined,
  };
}

function updateFadeControl(): void {
  const lossless = selectedMode === 'copy';
  fadeSegmented.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => {
    b.disabled = lossless || isBusy;
    const on = Number(b.dataset.value) === selectedFade;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-checked', String(on));
  });
  fadeHint.textContent = lossless
    ? 'Not available in Lossless mode, because fades re-encode every frame.'
    : 'Dip to black and silence at every join. Turns on a full re-encode.';
}

fadeSegmented.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => {
  b.addEventListener('click', () => {
    if (b.disabled) return;
    selectedFade = Number(b.dataset.value);
    try {
      localStorage.setItem(FADE_KEY, String(selectedFade));
    } catch {
      // not remembered
    }
    snapCache.clear();
    updateModeDescription();
    renderQueue();
  });
});

function updateMatchLoudnessControl(): void {
  updateFadeControl();
  updateInbandControl();
  updateEmbedCaptionsControl();
  const lossless = selectedMode === 'copy';
  matchLoudnessInput.disabled = lossless || isBusy;
  matchLoudnessInput.closest('.check-row')?.classList.toggle('is-disabled', lossless);
  matchLoudnessHint.textContent = lossless
    ? 'Not available in Lossless mode, because matching levels re-encodes the audio.'
    : 'Evens out quiet and loud clips. Video stays lossless when it can; only the audio is re-encoded.';
}

matchLoudnessInput.addEventListener('change', () => {
  try {
    localStorage.setItem(MATCH_LOUDNESS_KEY, matchLoudnessInput.checked ? '1' : '0');
  } catch {
    // Storage unavailable: the choice just isn't remembered.
  }
  snapCache.clear();
  renderQueue();
  updateEstimateUI();
});

function updateModeDescription(): void {
  updateMatchLoudnessControl();
  const showReencodeControls =
    selectedMode === 'reencode' ||
    (selectedMode === 'auto' &&
      Boolean(compat && chooseMixPlan('auto', compat, planOptions()) === 'reencode'));

  if (selectedMode === 'auto') {
    modeDesc.textContent =
      'Performs instant lossless packet copy when clips match, or hardware WebCodecs re-encoding when formats differ.';
  } else if (selectedMode === 'copy') {
    modeDesc.textContent =
      'Zero re-encoding. Fastest possible merge; requires identical codecs, dimensions, FPS, and audio settings.';
  } else {
    modeDesc.textContent =
      'Decodes and re-encodes every clip into a unified stream at the chosen resolution and FPS.';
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
            description: 'Video & Audio Files',
            accept: {
              'video/*': ['.mp4', '.mkv', '.mov', '.webm', '.m4v'],
              'audio/*': ['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.opus', '.flac'],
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

/* Easy wizard navigation */
function selectEasyFormat(format: EasyFormat): void {
  if (isBusy) return;
  formatManuallyChosen = true;
  if (format === selectedEasyFormat) return;
  selectedEasyFormat = format;
  try {
    localStorage.setItem(EASY_FORMAT_KEY, format);
  } catch {
    // choice just isn't remembered
  }
  snapCache.clear();
  if (focusedClipId) {
    // Mid-edit switch: patch the wizard chrome, plan and preview framing in
    // place. A queue re-render would rebuild the editor and make it jump.
    updateEasyWizard(clips.reduce((acc, clip) => acc + clipTrimmedDuration(clip), 0));
    updateEstimateUI();
  } else {
    renderQueue();
  }
  scheduleProjectSave();
}
/**
 * First screen has no Next button: tapping Video or Audio selects it and
 * continues to Add on its own. A short beat lets the zoom (selected grows,
 * other shrinks) be felt before advancing; reduced-motion advances almost
 * at once. Extra taps during the beat are ignored, so navigation fires
 * once. Tapping the already-selected card continues too (e.g. after Back).
 * Video clips work in both modes; pure audio files block switching to
 * Video (they have no picture) with an explanation instead of data loss.
 */
function chooseStartMode(kind: OutputKind): void {
  if (isBusy || resumeGateOpen || formatAdvanceTimer !== null) return;
  if (currentUiMode !== 'simple' || easyScreen !== 'format') return;
  if (kind === 'video' && hasPureAudioClips()) {
    modeStartNote.textContent =
      'This project has audio files, which have no picture. Remove them first, or stay in Audio.';
    modeStartNote.hidden = false;
    formatAnnouncer.textContent = modeStartNote.textContent;
    return;
  }
  modeStartNote.hidden = true;
  setOutputKind(kind);
  formatAnnouncer.textContent =
    kind === 'audio' ? 'Audio selected. Add your media.' : 'Video selected. Add your videos.';
  const beat = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 60 : 450;
  formatAdvanceTimer = setTimeout(() => {
    formatAdvanceTimer = null;
    if (currentUiMode === 'simple' && easyScreen === 'format' && !isBusy && !resumeGateOpen) {
      setEasyScreen('add');
    }
  }, beat);
}
for (const [btn, kind, other] of [
  [modeVideoBtn, 'video', modeAudioBtn],
  [modeAudioBtn, 'audio', modeVideoBtn],
] as const) {
  btn.addEventListener('click', () => chooseStartMode(kind));
  btn.addEventListener('keydown', (e) => {
    // Arrows only move focus between the two cards; Enter/Space (native
    // button click) confirms the focused card and continues.
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      other.focus();
    }
  });
}
// Top switchers on Add / Edit / Preview (static slots) and in the focused
// editor header (rebuilt per clip) all share one delegated handler.
document.querySelectorAll<HTMLElement>('.easy-format-switch-slot').forEach((slot) => {
  slot.innerHTML = formatSwitchHtml();
});
document.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-easy-format]');
  if (btn?.dataset.easyFormat) selectEasyFormat(btn.dataset.easyFormat as EasyFormat);
});
easyAddBtn.addEventListener('click', () => void openPicker('append'));
addBackBtn.addEventListener('click', () => setEasyScreen('format'));
addNextBtn.addEventListener('click', () => {
  if (clips.length >= 1) setEasyScreen('edit');
});
editBackBtn.addEventListener('click', () => setEasyScreen('add'));
editNextBtn.addEventListener('click', () => {
  if (clips.length >= 1) setEasyScreen('merge');
});
mergeBackBtn.addEventListener('click', () => {
  if (!isBusy) setEasyScreen('edit');
});

fileInput.addEventListener('change', async () => {
  const items = Array.from(fileInput.files ?? []).map((file) => ({ file }));
  await appendPendingFiles(items, pendingInsertMode);
});

/** Clear the project back to the Video/Audio start (Easy) or empty queue. */
function clearProjectToStart(): void {
  if (isBusy || resumeGateOpen) return;
  sessionCompletedAt = null;
  sessionInterrupted = false;
  formatManuallyChosen = false;
  selectedEasyQuality = '1080';
  qualityCapabilityNote = null;
  cancelCaptionJob(true);
  captionErrors.clear();
  audioPreview.stop();
  dismissProgressSheet();
  clearExportExtras();
  downloadFallbackBtn.style.display = 'none';
  jobError.style.display = 'none';
  for (const clip of clips) void deleteOpfsConversion(clip.opfsTempName);
  clips = [];
  compat = null;
  openTrimIds.clear();
  focusedClipId = null;
  document.documentElement.dataset.easyFocus = '';
  document.body.dataset.easyFocus = '';
  updateModeDescription();
  if (currentUiMode === 'simple') setEasyScreen('format');
  else renderQueue();
  onQueueChanged();
}

clearBtn.addEventListener('click', clearProjectToStart);

/*
 * Post-export success sheet (Easy only): after the file is actually saved
 * (save-picker stream finished) or downloaded (blob auto-download fired),
 * celebrate briefly and offer Start new project vs Keep editing. Dismissing
 * via Keep editing / Esc / backdrop resumes the project exactly as-is and
 * never re-prompts until the next export. The completed-export session mark
 * already stands; any later change clears it (scheduleProjectSave), making
 * the project resumable again.
 */
let successSheetOpen = false;

function showSuccessSheet(opts: {
  audioOnly: boolean;
  fileName: string;
  bytes: number;
  savedVia: ExportSaveKind;
  canSaveAgain: boolean;
}): void {
  const copy = successSheetCopy(opts);
  successTitle.textContent = copy.title;
  successFile.textContent = copy.fileLine;
  successMessage.textContent = copy.message;
  successSaveAgainBtn.hidden = !opts.canSaveAgain;
  // Chapters/subtitles ride in this sheet in Easy — the one place the
  // user is guaranteed to see, with Keep editing as the clear exit.
  const chapters = opts.audioOnly ? null : lastExportChapters;
  const subtitles = opts.audioOnly ? null : lastExportSubtitles;
  successCopyChaptersBtn.hidden = !chapters;
  successCopyChaptersBtn.textContent = 'Copy YouTube chapters';
  successChaptersWarn.hidden = !chapters?.warnings.length;
  successChaptersWarn.textContent = chapters?.warnings.join(' ') ?? '';
  successChaptersDetails.hidden = !chapters;
  successChaptersDetails.open = false;
  successChaptersText.textContent = chapters?.text ?? '';
  successChaptersFallback.hidden = true;
  successChaptersFallback.value = chapters?.text ?? '';
  successSubtitleActions.hidden = !subtitles;
  successSubtitlesNote.hidden = !subtitles;
  successSubtitlesNote.textContent = subtitles
    ? subtitles.embedded
      ? `Subtitles (${subtitles.cueCount} cues) are embedded in the video; .srt/.vtt sidecars are here too.`
      : `Merged subtitles ready (${subtitles.cueCount} cues).`
    : '';
  successExtras.hidden = !chapters && !subtitles;
  successSheetOpen = true;
  successSheet.hidden = false;
  document.body.dataset.successSheet = '1';
  setBackgroundInert(true, 'successSheet');
  // Heading first: an accidental Enter can't start a new project.
  successTitle.focus({ preventScroll: true });
}

function closeSuccessSheet(startNew: boolean): void {
  if (!successSheetOpen) return;
  successSheetOpen = false;
  successSheet.hidden = true;
  document.body.dataset.successSheet = '';
  setBackgroundInert(false, 'successSheet');
  // Full cleanup either way: the progress overlay (and its chapters /
  // subtitles boxes) must not be left covering Preview — that was the
  // Android trap. Keep editing lands back on a clean Preview.
  dismissProgressSheet();
  if (startNew) {
    clearProjectToStart();
    modeVideoBtn.focus({ preventScroll: true });
  } else {
    mixBtn.focus({ preventScroll: true });
  }
}

successKeepBtn.addEventListener('click', () => closeSuccessSheet(false));
successNewBtn.addEventListener('click', () => closeSuccessSheet(true));
successSaveAgainBtn.addEventListener('click', () => downloadFallbackBtn.click());
downloadFallbackBtn.addEventListener('click', (ev) => {
  if (!exportRetryAction) return; // normal Save File download
  ev.preventDefault();
  const action = exportRetryAction;
  exportRetryAction = null;
  downloadFallbackBtn.style.display = 'none';
  action();
});

/** Show a one-tap recovery action in the progress sheet after a failure. */
function showExportRetry(label: string, action: () => void): void {
  exportRetryAction = action;
  downloadFallbackBtn.removeAttribute('download');
  downloadFallbackBtn.href = '#';
  downloadFallbackBtn.textContent = label;
  downloadFallbackBtn.style.display = 'inline-flex';
}
let successCopyResetTimer: ReturnType<typeof setTimeout> | null = null;
successCopyChaptersBtn.addEventListener('click', async () => {
  if (!lastExportChapters) return;
  try {
    await navigator.clipboard.writeText(lastExportChapters.text);
    successCopyChaptersBtn.textContent = 'Copied ✓';
    if (successCopyResetTimer) clearTimeout(successCopyResetTimer);
    successCopyResetTimer = setTimeout(() => {
      successCopyChaptersBtn.textContent = 'Copy YouTube chapters';
    }, 2500);
  } catch {
    // Clipboard blocked (permissions/insecure context): reveal the text
    // selected, so a long-press / Ctrl+C still works on Android.
    successChaptersFallback.hidden = false;
    successChaptersFallback.focus({ preventScroll: true });
    successChaptersFallback.select();
    successCopyChaptersBtn.textContent = 'Copy the text below';
  }
});
successDownloadSrtBtn.addEventListener('click', downloadMergedSrt);
successDownloadVttBtn.addEventListener('click', downloadMergedVtt);
successSheet.addEventListener('click', (ev) => {
  if (ev.target === successSheet) closeSuccessSheet(false);
});
successSheet.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    closeSuccessSheet(false);
    return;
  }
  if (ev.key !== 'Tab') return;
  const focusables = Array.from(
    successSheet.querySelectorAll<HTMLElement>(
      'button:not(:disabled), summary, textarea:not([hidden])',
    ),
  ).filter((el) => el.getClientRects().length > 0);
  if (focusables.length === 0) {
    ev.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (ev.shiftKey && (document.activeElement === first || document.activeElement === successTitle)) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && document.activeElement === last) {
    ev.preventDefault();
    first.focus();
  }
});

// Window-wide file drag & drop
window.addEventListener('dragenter', (e) => {
  if (dragStartIndex === null && !isBusy && !resumeGateOpen && !successSheetOpen && !focusedClipId && e.dataTransfer?.types.includes('Files')) {
    fileDragDepth++;
    dropOverlay.classList.add('visible');
  }
});

window.addEventListener('dragover', (e) => {
  if (dragStartIndex === null && !isBusy && !resumeGateOpen && !successSheetOpen && !focusedClipId && e.dataTransfer?.types.includes('Files')) {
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
  if (dragStartIndex !== null || isBusy || resumeGateOpen || successSheetOpen || focusedClipId) return;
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

function finishSuccessUI(usedMode: UsedMode, fileName: string, blob?: Blob, inband = false): void {
  exportRetryAction = null;
  cancelBtn.style.display = 'none';
  progressCloseBtn.hidden = false;
  const via = inband ? (activeExportConfig().container === 'mkv' ? ' (in-band headers)' : ' (avc3)') : '';
  jobStatusLabel.textContent =
    usedMode === 'audio-only'
      ? 'Your audio is ready'
      : `Completed · ${
          usedMode === 'copy'
            ? `Lossless${via}`
            : usedMode === 'audio'
              ? `Lossless video${via}, audio re-encoded`
              : 'Re-encoded'
        }`;
  downloadFallbackBtn.textContent = usedMode === 'audio-only' ? 'Save Audio' : 'Save File';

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
  jobClips: ClipMetadata[] = expandClipRanges(clips),
  decoderAccel: 'no-preference' | 'prefer-software' = 'no-preference',
): Promise<{
  usedMode: UsedMode;
  fileName: string;
  bytesWritten: number;
  elapsedSec: number;
  streamedToDisk: boolean;
  blob?: Blob;
  segments?: MixSegment[];
  inbandHeaders?: boolean;
  hasEmbeddedCaptions?: boolean;
}> {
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
          segments: msg.segments,
          inbandHeaders: msg.inbandHeaders,
          hasEmbeddedCaptions: msg.hasEmbeddedCaptions,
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

    const cfg = activeExportConfig();
    const payload: WorkerStartMessage = {
      type: 'start',
      clips: jobClips,
      mode: cfg.mode,
      container: cfg.container,
      targetResolution: cfg.targetResolution,
      targetFps: cfg.targetFps,
      quality: cfg.quality,
      suggestedFileName,
      matchLoudness: cfg.matchLoudness,
      fadeSec: cfg.fadeSec,
      inbandHeaders: cfg.inbandHeaders,
      embedCaptions: cfg.embedCaptions,
      exactResolution: activeExactResolution(),
      audioOnly: cfg.audioOnly,
      audioFormat: cfg.audioFormat,
      saveHandle,
      decoderAccel,
    };

    try {
      worker.postMessage(payload);
    } catch (err) {
      reject(err);
    }
  });
}

mixBtn.addEventListener('click', async () => {
  if (clips.length < 1 || isBusy) return;

  // Dolby/undecodable clips that block this plan: offer the on-device
  // conversion first, then continue this same export automatically.
  // A pure lossless copy needs no decoders and is never interrupted.
  const cfg = activeExportConfig();
  let jobClips = expandClipRanges(clips);
  const blockers = decodeBlockersForPlan(
    clips,
    cfg.mode,
    analyzeCompatibility(jobClips),
    planOptions(),
  );
  let decodeFixFailure = '';
  if (blockers.length > 0) {
    const outcome = await offerDecodeFixInQueue(blockers, 'export');
    if (outcome.converted > 0) {
      jobClips = expandClipRanges(clips);
    }
    if (outcome.failed.length > 0) decodeFixFailure = outcome.failed.join('\n');
    if (clips.length < 1 || isBusy) return;
  }

  // Refuse jobs that can't succeed before the save dialog creates an output file.
  const rawPreflightError = preflightMix(
    jobClips,
    cfg.mode,
    analyzeCompatibility(jobClips),
    planOptions(),
  );
  const preflightError = rawPreflightError
    ? [decodeFixFailure, rawPreflightError].filter(Boolean).join('\n')
    : null;
  if (preflightError) {
    progressBox.classList.add('active');
    jobStatusLabel.textContent = 'Cannot Export';
    jobStageLabel.textContent = '';
    jobError.style.display = 'block';
    jobError.textContent = preflightError;
    cancelBtn.style.display = 'none';
    progressCloseBtn.hidden = false;
    downloadFallbackBtn.style.display = 'none';
    void logEvent({
      event: 'export_preflight_blocked',
      level: 'warn',
      context: {
        mode: cfg.mode,
        container: cfg.container,
        clipCount: clips.length,
        inbandHeaders: cfg.inbandHeaders,
        reason: preflightError,
      },
    });
    return;
  }

  // Audio-only: settle MP3 vs M4A/Opus before naming/saving, so the save
  // dialog offers the right file type (and the MP3 encoder is loaded).
  let audioSpec: Awaited<ReturnType<typeof chooseAudioOnlySpec>> | null = null;
  if (cfg.audioOnly) {
    try {
      audioSpec = await chooseAudioOnlySpec(jobClips, cfg.audioFormat ?? 'mp3');
    } catch (err) {
      progressBox.classList.add('active');
      jobStatusLabel.textContent = 'Cannot Export';
      jobStageLabel.textContent = '';
      jobError.style.display = 'block';
      jobError.textContent = err instanceof Error ? err.message : String(err);
      cancelBtn.style.display = 'none';
      progressCloseBtn.hidden = false;
      downloadFallbackBtn.style.display = 'none';
      return;
    }
  }
  const suggestedFileName = audioSpec
    ? withAudioExtension(outputFileName(), audioSpec.extension)
    : outputFileName();

  // Storage preflight (issue #22): when the output cannot stream straight
  // to a user-chosen file, it lives in browser storage / memory first, so
  // fail plainly *before* encoding if it clearly cannot fit. A picker file
  // is on the user's disk — browser quota never blocks that path.
  const estimatedBytes = estimateOutputBytes().bytes;
  if (forceBlobNextExport || typeof window.showSaveFilePicker !== 'function') {
    let decision: ReturnType<typeof storageQuotaDecision> = { ok: true, freeBytes: null };
    try {
      const { quota, usage } = (await navigator.storage?.estimate?.()) ?? {};
      decision = storageQuotaDecision({
        estimatedBytes,
        quota,
        usage,
        target: 'memory-download',
      });
    } catch {
      // estimate() unsupported — proceed; write errors are friendly now.
    }
    if (!decision.ok) {
      // Don't trap the next attempt in download mode: a picker file on disk
      // is exactly the way out of a browser-storage quota block.
      forceBlobNextExport = false;
      progressBox.classList.add('active');
      jobStatusLabel.textContent = 'Cannot Export';
      jobStageLabel.textContent = '';
      jobError.style.display = 'block';
      jobError.textContent = decision.message ?? 'Not enough free browser storage for this export.';
      cancelBtn.style.display = 'none';
      progressCloseBtn.hidden = false;
      downloadFallbackBtn.style.display = 'none';
      void logEvent({
        event: 'export_storage_preflight_blocked',
        level: 'warn',
        context: { clipCount: clips.length, estimatedBytes: Math.round(estimatedBytes) },
      });
      return;
    }
  }

  let saveHandle: FileSystemFileHandle | null = null;
  if (!forceBlobNextExport && typeof window.showSaveFilePicker === 'function') {
    try {
      saveHandle = await window.showSaveFilePicker({
        suggestedName: suggestedFileName,
        types: [
          audioSpec
            ? {
                description: `${audioSpec.extension.toUpperCase()} Audio`,
                accept: { [audioSpec.mimeType]: [`.${audioSpec.extension}`] },
              }
            : cfg.container === 'mkv'
              ? { description: 'Matroska Video', accept: { 'video/x-matroska': ['.mkv'] } }
              : { description: 'MP4 Video', accept: { 'video/mp4': ['.mp4'] } },
        ],
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      if (err instanceof DOMException && err.name === 'NotAllowedError') {
        // The click's user activation expired during a long audio
        // conversion; fall back to a normal download instead of failing.
        saveHandle = null;
      } else {
        void logError('save_picker_error', err, 'showSaveFilePicker');
        throw err;
      }
    }
  }

  if (fallbackDownloadUrl) {
    URL.revokeObjectURL(fallbackDownloadUrl);
    fallbackDownloadUrl = null;
  }

  const jobStart = performance.now();
  const exportDecoderAccel = nextExportDecoderAccel;
  nextExportDecoderAccel = 'no-preference';
  forceBlobNextExport = false;
  exportRetryAction = null;
  // Easy success sheet, shown in finally once busy state settles. Set only
  // after the file is saved (picker stream) or downloaded (blob), below.
  let pendingSuccess: Parameters<typeof showSuccessSheet>[0] | null = null;
  const totalInputDur = clips.reduce((acc, c) => acc + clipTrimmedDuration(c), 0);
  lastTrackedProgress = null;
  cancelCaptionJob(true);
  audioPreview.stop();
  stopFinalPreview();
  setBusyState(true);
  renderQueue();
  await acquireWakeLock();

  progressBox.classList.add('active');
  jobStatusLabel.textContent = cfg.audioOnly
    ? 'Making your audio…'
    : clips.length === 1
      ? 'Making your video…'
      : 'Mixing…';
  chaptersBox.style.display = 'none';
  subtitlesBox.style.display = 'none';
  clearExportExtras();
  progressCloseBtn.hidden = true;
  jobError.style.display = 'none';
  downloadFallbackBtn.style.display = 'none';
  cancelBtn.style.display = 'inline-flex';
  cancelBtn.disabled = false;

  const customGainCount = clips.filter(
    (c) => c.hasAudio && (Boolean(c.audioMuted) || Math.abs(c.audioGainDb ?? 0) >= 0.05),
  ).length;
  void logEvent({
    event: 'mix_start',
    context: {
      uiMode: currentUiMode,
      mode: cfg.mode,
      container: cfg.container,
      audioOnly: Boolean(cfg.audioOnly),
      audioOnlyCodec: audioSpec?.codec ?? null,
      resolution: cfg.targetResolution,
      fps: cfg.targetFps,
      quality: cfg.quality,
      clipCount: clips.length,
      totalInputDurationSec: Number(totalInputDur.toFixed(2)),
      canPacketCopy: compat?.canPacketCopy ?? null,
      mismatchedCount: compat?.mismatchedIndices.length ?? 0,
      matchLoudness: cfg.matchLoudness,
      audioGainCount: customGainCount,
      fadeSec: cfg.fadeSec,
      inbandHeaders: cfg.inbandHeaders,
      hasSaveHandle: Boolean(saveHandle),
      gpu: gpuCaps?.adapterName ?? null,
    },
  });

  try {
    let usedMode: UsedMode;
    let fileName: string;
    let bytesWritten: number;
    let elapsedSec: number;
    let streamedToDisk: boolean;
    let usedWorker = true;
    let workerStartedWork = false;
    let blob: Blob | undefined;
    let segments: MixSegment[] | undefined;
    let inbandHeaders: boolean | undefined;
    let hasEmbeddedCaptions: boolean | undefined;

    try {
      const workerResult = await runMixInWorker(
        saveHandle,
        suggestedFileName,
        () => {
          workerStartedWork = true;
        },
        expandClipRanges(clips),
        exportDecoderAccel,
      );
      ({
        usedMode,
        fileName,
        bytesWritten,
        elapsedSec,
        streamedToDisk,
        blob,
        segments,
        inbandHeaders,
        hasEmbeddedCaptions,
      } = workerResult);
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
        context: { mode: cfg.mode, container: cfg.container, hasSaveHandle: Boolean(saveHandle) },
      });
      usedWorker = false;
      activeWorker?.terminate();
      activeWorker = null;
      activeAbort = new AbortController();
      const writableStream = saveHandle ? await saveHandle.createWritable() : null;
      const result = await mixVideos({
        clips: expandClipRanges(clips),
        mode: cfg.mode,
        container: cfg.container,
        targetResolution: cfg.targetResolution,
        targetFps: cfg.targetFps,
        quality: cfg.quality,
        suggestedFileName,
        matchLoudness: cfg.matchLoudness,
        fadeSec: cfg.fadeSec,
        inbandHeaders: cfg.inbandHeaders,
        embedCaptions: cfg.embedCaptions,
        exactResolution: activeExactResolution(),
        audioOnly: cfg.audioOnly,
        audioFormat: cfg.audioFormat,
        writableStream,
        decoderAccel: exportDecoderAccel,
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
      segments = result.segments;
      inbandHeaders = result.inbandHeaders;
      hasEmbeddedCaptions = result.hasEmbeddedCaptions;
    }

    finishSuccessUI(usedMode, fileName, blob, inbandHeaders);
    markProjectCompleted();
    if (currentUiMode === 'simple') {
      pendingSuccess = {
        audioOnly: usedMode === 'audio-only',
        fileName: saveHandle?.name ?? fileName,
        bytes: bytesWritten,
        savedVia: saveHandle ? 'picker' : 'download',
        canSaveAgain: Boolean(blob),
      };
    }
    if (usedMode === 'audio-only') {
      chaptersBox.style.display = 'none';
      subtitlesBox.style.display = 'none';
      clearExportExtras();
    } else {
      showChapters(segments ?? []);
      showMergedSubtitles(segments ?? [], fileName, Boolean(hasEmbeddedCaptions));
    }
    void logEvent({
      event: 'mix_done',
      timings: {
        totalWallMs: Math.round(performance.now() - jobStart),
        elapsedSec: Number(elapsedSec.toFixed(2)),
        speedMultiplier: elapsedSec > 0 ? Number((totalInputDur / elapsedSec).toFixed(2)) : null,
        bytesWritten,
      },
      context: {
        uiMode: currentUiMode,
        usedMode,
        usedWorker,
        streamedToDisk,
        container: cfg.container,
        resolution: cfg.targetResolution,
        fps: cfg.targetFps,
        quality: cfg.quality,
        clipCount: clips.length,
        segmentCount: segments?.length ?? 0,
        inbandHeaders: Boolean(inbandHeaders),
        matchLoudness: cfg.matchLoudness,
        audioGainCount: customGainCount,
        fadeSec: cfg.fadeSec,
        totalInputDurationSec: Number(totalInputDur.toFixed(2)),
        gpu: gpuCaps?.adapterName ?? null,
      },
    });
  } catch (err) {
    cancelBtn.style.display = 'none';
    progressCloseBtn.hidden = false;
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
      const classified = classifyExportError(err, {
        codec: clips[compat?.referenceIndex ?? 0]?.videoCodecString ??
          clips[compat?.referenceIndex ?? 0]?.videoCodec,
      });
      jobError.textContent = classified.friendlyMessage;
      // One-tap recovery: a different save place / download for write and
      // quota failures (issues #27/#22), software decoder then on-device
      // conversion for decoder failures (issue #21). Edits are untouched.
      if (classified.kind === 'write' || classified.kind === 'quota') {
        if (saveHandle && estimatedBytes <= 512 * 1024 * 1024) {
          showExportRetry('Retry as a download', () => {
            forceBlobNextExport = true;
            mixBtn.click();
          });
        } else if (saveHandle) {
          showExportRetry('Choose a different place & retry', () => mixBtn.click());
        } else {
          showExportRetry('Try again', () => mixBtn.click());
        }
      } else if (classified.kind === 'decoder') {
        if (exportDecoderAccel !== 'prefer-software') {
          showExportRetry('Retry with software decoder', () => {
            nextExportDecoderAccel = 'prefer-software';
            mixBtn.click();
          });
        } else {
          showExportRetry('Convert clips & retry', () => {
            void (async () => {
              const targets = clips.filter((c) => c.width);
              const outcome = await offerDecodeFix(targets, {
                context: 'export',
                apply: swapQueueClip,
                force: true,
              });
              if (outcome.converted > 0) mixBtn.click();
              else if (outcome.failed.length > 0) alert(outcome.failed.join('\n'));
            })();
          });
        }
      }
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
    setBusyState(false);
    if (
      saveHandle &&
      !/^(Completed|Your (video|audio) is ready)/.test(jobStatusLabel.textContent ?? '')
    ) {
      await removeEmptyOutput(saveHandle);
    }
    await releaseWakeLock();
    renderQueue();
    if (pendingSuccess) showSuccessSheet(pendingSuccess);
  }
});

/**
 * The save dialog creates the output file up front. If the job then fails or is
 * cancelled before anything is written, delete that empty file so users aren't left
 * with a 0-byte "video". Files with content (e.g. an overwritten original that the
 * aborted write left intact) are never touched.
 */
// ---------- Save, resume or start a new project ----------

/*
 * One focused choice at startup, nothing else: if a saved project exists the
 * user must pick Resume or New project before touching anything (Esc does not
 * dismiss it). Missing files are located inside the same surface. After that
 * decision the project auto-saves on every meaningful change — queue, format,
 * screen, focused clip, mode — so a restart lands exactly where they left.
 */

function writeSessionMarker(state: SessionMarker | null): void {
  try {
    if (state) localStorage.setItem(SESSION_MARKER_KEY, JSON.stringify({ state, at: Date.now() }));
    else localStorage.removeItem(SESSION_MARKER_KEY);
  } catch {
    // Marker is best-effort; the saved session itself is the source of truth.
  }
}

function buildSavedSession(): SavedSession | null {
  if (clips.length === 0) return null;
  const focusedIndex = focusedClipId ? clips.findIndex((c) => c.id === focusedClipId) : -1;
  return {
    version: 2,
    savedAt: Date.now(),
    entries: clips.map(toSessionEntry),
    format: selectedEasyFormat,
    outputKind: selectedOutputKind,
    audioFormat: selectedAudioFormat,
    easyQuality: selectedEasyQuality,
    easyScreen,
    focusedIndex: focusedIndex >= 0 ? focusedIndex : null,
    uiMode: currentUiMode,
    interrupted: sessionInterrupted,
    completedAt: sessionCompletedAt,
  };
}

function saveProjectNow(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!sessionArmed || restoring) return;
  const session = buildSavedSession();
  if (!session) writeSessionMarker(null);
  saveQueueSession(session).catch((err) => void logError('queue_save_error', err, 'storage'));
}

/**
 * Auto-save after a meaningful change. Any change after a completed export
 * makes the project live work again, so it clears the completed marker.
 */
function scheduleProjectSave(): void {
  if (!sessionArmed || restoring || resumeGateOpen) return;
  sessionCompletedAt = null;
  if (clips.length > 0 && !isBusy) writeSessionMarker('active');
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveProjectNow();
  }, 400);
}

function onQueueChanged(): void {
  if (restoring || resumeGateOpen || !sessionArmed) return;
  sessionInterrupted = false;
  scheduleProjectSave();
}

/** Export/normalize/batch/captions: a crash from here reads as "interrupted". */
function markWorkStarted(): void {
  if (!sessionArmed || clips.length === 0) return;
  sessionInterrupted = true;
  writeSessionMarker('busy');
  saveProjectNow();
}

function markWorkFinished(): void {
  if (isBusy || activeCaptionJob) return;
  sessionInterrupted = false;
  if (clips.length > 0 && !sessionCompletedAt) writeSessionMarker('active');
  else if (!sessionCompletedAt) writeSessionMarker(null);
  if (sessionArmed && !restoring) saveProjectNow();
}

function setBusyState(busy: boolean): void {
  isBusy = busy;
  if (busy) markWorkStarted();
  else markWorkFinished();
}

/**
 * Successful export: the project is done. It stays saved (so an accidental
 * reload right after doesn't lose the queue mid-download) but is marked
 * completed, and the next visit starts fresh without asking. Changing
 * anything afterwards clears the mark and makes it resumable again.
 */
function markProjectCompleted(): void {
  sessionCompletedAt = Date.now();
  sessionInterrupted = false;
  writeSessionMarker(null);
  saveProjectNow();
}

/* ---- The focused Resume / New project surface ---- */

function setBackgroundInert(inert: boolean, exceptId = 'resumeGate'): void {
  document
    .querySelectorAll<HTMLElement>(`body > *:not(#${exceptId}):not(#bootLoader)`)
    .forEach((el) => {
      if (inert) el.setAttribute('inert', '');
      else el.removeAttribute('inert');
    });
}

function showResumeGate(state: 'checking' | 'choice' | 'restoring' | 'locate'): void {
  resumeGateOpen = true;
  resumeGateState = state;
  resumeGate.hidden = false;
  resumeGate.classList.toggle('is-checking', state === 'checking');
  resumeGate.classList.toggle('is-restoring', state === 'restoring');
  resumeGate.setAttribute('aria-busy', String(state === 'checking' || state === 'restoring'));
  resumeActions.hidden = state !== 'choice';
  resumeLocateActions.hidden = state !== 'locate';
  resumeSummary.hidden = state === 'checking';
  document.body.dataset.resumeGate = '1';
  setBackgroundInert(true);
}

function hideResumeGate(): void {
  resumeGateOpen = false;
  pendingResumeSession = null;
  resumeGate.hidden = true;
  resumeGate.classList.remove('is-checking', 'is-restoring');
  resumeGate.setAttribute('aria-busy', 'false');
  document.body.dataset.resumeGate = '';
  setBackgroundInert(false);
  delete document.documentElement.dataset.boot;
}

// Esc never dismisses the choice; Tab stays inside the surface.
resumeGate.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    return;
  }
  if (ev.key !== 'Tab') return;
  const focusables = Array.from(
    resumeGate.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
  ).filter((b) => b.getClientRects().length > 0);
  if (focusables.length === 0) {
    ev.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (ev.shiftKey && document.activeElement === first) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && document.activeElement === last) {
    ev.preventDefault();
    first.focus();
  }
});

function screenLabel(screen: EasyScreen): string {
  return screen === 'format'
    ? 'Create'
    : screen === 'add'
      ? 'Add videos'
      : screen === 'edit'
        ? 'Edit'
        : 'Preview';
}

function populateResumeSummary(session: SavedSession): void {
  const summary = summarizeSession(session);
  const format = summary.format ?? selectedEasyFormat;
  const mode = summary.uiMode ?? currentUiMode;
  resumePills.replaceChildren();
  const pill = (text: string, className = '') => {
    const el = document.createElement('span');
    el.className = `resume-pill ${className}`.trim();
    el.textContent = text;
    resumePills.appendChild(el);
  };
  if (mode === 'advanced') {
    pill('Advanced');
  } else if (summary.outputKind === 'audio') {
    pill('♪ Audio only', 'is-audio-only');
    if (summary.easyScreen) pill(screenLabel(summary.easyScreen));
  } else {
    pill(
      format === 'portrait' ? '▯ Portrait 9:16' : '▭ Landscape 16:9',
      `is-format-${format}`,
    );
    if (summary.easyScreen) pill(screenLabel(summary.easyScreen));
  }
  if (mode === 'advanced' && summary.outputKind === 'audio') pill('♪ Audio only', 'is-audio-only');
  pill(`${summary.clipCount} video${summary.clipCount === 1 ? '' : 's'}`);
  if (summary.keptDurationSec !== null && summary.keptDurationSec > 0) {
    pill(`Keeping ${fmtDuration(summary.keptDurationSec)}`);
  }
  pill(`Saved ${describeSavedAgo(summary.savedAt)}`);

  resumeNames.replaceChildren();
  const shown = summary.names.slice(0, 6);
  for (const name of shown) {
    const chip = document.createElement('span');
    chip.className = 'resume-name-chip';
    chip.textContent = name;
    chip.title = name;
    resumeNames.appendChild(chip);
  }
  if (summary.names.length > shown.length) {
    const chip = document.createElement('span');
    chip.className = 'resume-name-chip';
    chip.textContent = `+${summary.names.length - shown.length} more`;
    resumeNames.appendChild(chip);
  }
}

async function offerRestore(): Promise<void> {
  showResumeGate('checking');
  let raw: unknown = null;
  try {
    raw = await Promise.race([
      loadQueueSession(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
    ]);
  } catch {
    raw = null;
  }
  if (clips.length > 0 || sessionArmed) {
    // Something already started (shouldn't happen behind the gate): don't ask.
    sessionArmed = true;
    hideResumeGate();
    return;
  }
  const decision = sessionResumeDecision(raw);
  if (decision.kind === 'fresh') {
    sessionArmed = true;
    writeSessionMarker(null);
    if (decision.clearSaved) {
      saveQueueSession(null).catch((err) => void logError('queue_save_error', err, 'storage'));
    }
    hideResumeGate();
    return;
  }

  const session = decision.session;
  // A leftover marker means the last visit never exited cleanly (crash, kill,
  // tab discard, or it died mid-export) — say so plainly.
  if (previousSessionMarker) session.interrupted = true;
  pendingResumeSession = session;
  const summary = summarizeSession(session);
  const mode = summary.uiMode ?? currentUiMode;
  resumeKicker.textContent = 'Welcome back';
  resumeTitle.textContent = summary.interrupted
    ? 'Your last session was interrupted'
    : 'Resume your project?';
  resumeMessage.textContent = summary.interrupted
    ? 'Your videos and edits are saved. Resume where you left off, or start a new project.'
    : 'Pick up right where you left off, or start a new project.';
  resumeBtnHint.textContent =
    mode === 'advanced'
      ? 'Back to your videos'
      : `Back to ${screenLabel(resolveResumeLanding(session, summary.clipCount).easyScreen)}`;
  populateResumeSummary(session);
  showResumeGate('choice');
  delete document.documentElement.dataset.boot;
  resumeBtn.focus({ preventScroll: true });
}

function clearProjectState(): void {
  cancelCaptionJob(true);
  captionErrors.clear();
  audioPreview.stop();
  stopFinalPreview();
  dismissProgressSheet();
  clearExportExtras();
  for (const clip of clips) void deleteOpfsConversion(clip.opfsTempName);
  clips = [];
  compat = null;
  openTrimIds.clear();
  focusedClipId = null;
  document.documentElement.dataset.easyFocus = '';
  document.body.dataset.easyFocus = '';
  sessionCompletedAt = null;
  sessionInterrupted = false;
  formatManuallyChosen = false;
  selectedEasyQuality = '1080';
  qualityCapabilityNote = null;
}

async function startNewProject(): Promise<void> {
  if (resumeGateState !== 'choice' && resumeGateState !== 'locate') return;
  const mode = pendingResumeSession?.uiMode ?? currentUiMode;
  restoring = null;
  pendingResumeSession = null;
  clearProjectState();
  sessionArmed = true;
  writeSessionMarker(null);
  await saveQueueSession(null).catch((err) => void logError('queue_save_error', err, 'storage'));
  applyUiMode(mode, true);
  hideResumeGate();
  if (mode === 'simple') setEasyScreen('format');
  else renderQueue();
  void logEvent({ event: 'project_new' });
}

async function resumeProject(): Promise<void> {
  const session = pendingResumeSession;
  if (!session || isBusy || resumeGateState !== 'choice') return;
  if (session.format) {
    selectedEasyFormat = session.format;
    formatManuallyChosen = true;
    try {
      localStorage.setItem(EASY_FORMAT_KEY, session.format);
    } catch {
      // choice just isn't remembered
    }
  }
  selectedEasyQuality = resolveEasyQualityChoice(session.easyQuality);
  qualityCapabilityNote = null;
  if (session.audioFormat) {
    selectedAudioFormat = session.audioFormat;
    try {
      localStorage.setItem(AUDIO_FORMAT_KEY, session.audioFormat);
    } catch {
      // choice just isn't remembered
    }
  }
  if (session.outputKind) {
    selectedOutputKind = session.outputKind;
    try {
      localStorage.setItem(OUTPUT_KIND_KEY, session.outputKind);
    } catch {
      // choice just isn't remembered
    }
  }
  applyUiMode(session.uiMode ?? currentUiMode, true);
  resumeKicker.textContent = 'Welcome back';
  resumeTitle.textContent = 'Resuming…';
  resumeMessage.textContent = 'Opening your videos.';
  populateResumeSummary(session);
  showResumeGate('restoring');
  await restoreSession(session);
}

resumeBtn.addEventListener('click', () => void resumeProject());
newProjectBtn.addEventListener('click', () => void startNewProject());
resumeLocateNewBtn.addEventListener('click', () => void startNewProject());
resumeSkipBtn.addEventListener('click', () => {
  if (resumeGateState === 'locate') finishRestore();
});
resumeLocateBtn.addEventListener('click', () => {
  if (resumeGateState !== 'locate') return;
  restoreInput.value = '';
  restoreInput.click();
});

async function restoreSession(session: SavedSession): Promise<void> {
  const stamp = Date.now();
  const slots: Array<ClipMetadata | null> = [];
  const missing: number[] = [];
  restoring = { session, slots, missing, shown: new Set() };
  for (let i = 0; i < session.entries.length; i++) {
    const e = session.entries[i];
    const file = e.fileHandle ? await fileFromHandle(e.fileHandle) : null;
    let clip: ClipMetadata | null = null;
    if (file) {
      try {
        clip = applySessionTrim(await probeVideoFile(file, `restored-${stamp}-${i}`, e.fileHandle), e);
      } catch {
        clip = null;
      }
    }
    slots.push(clip);
    if (!clip) missing.push(i);
  }
  finishOrAskForMissing();
}

function finishOrAskForMissing(): void {
  if (!restoring) return;
  const { session, slots, missing, shown } = restoring;
  clips = mergeRestored(clips, slots, shown);
  slots.forEach((c) => c && shown.add(c));
  const stillMissing = missing.filter((i) => !slots[i]);
  if (stillMissing.length === 0) {
    finishRestore();
    return;
  }
  // Still inside the focused surface: locate the rest, skip, or start over.
  const names = [...new Set(stillMissing.map((i) => session.entries[i].name))];
  resumeKicker.textContent = 'Almost there';
  resumeTitle.textContent = 'Find your videos';
  resumeMessage.textContent =
    `${names.length} file${names.length === 1 ? '' : 's'} must be picked again ` +
    `(the browser didn't keep access): ${names.join(', ')}` +
    (clips.length ? ` ${clips.length} already restored.` : '');
  populateResumeSummary(session);
  showResumeGate('locate');
  resumeLocateBtn.focus({ preventScroll: true });
}

restoreInput.addEventListener('change', async () => {
  if (!restoring) return;
  const files = Array.from(restoreInput.files ?? []);
  restoreInput.value = '';
  if (files.length === 0) return;
  showResumeGate('restoring');
  resumeTitle.textContent = 'Resuming…';
  resumeMessage.textContent = 'Opening your videos.';
  const { session, slots, missing } = restoring;
  const open = missing.filter((i) => !slots[i]);
  const matches = matchFilesToEntries(session.entries, open, files);
  const stamp = Date.now();
  for (const [i, file] of matches) {
    try {
      slots[i] = applySessionTrim(await probeVideoFile(file, `restored-${stamp}-${i}`), session.entries[i]);
    } catch {
      // stays missing
    }
  }
  finishOrAskForMissing();
});

function finishRestore(): void {
  if (!restoring) return;
  const { session, slots } = restoring;
  const count = clips.length;
  const total = session.entries.length;
  restoring = null;
  sessionArmed = true;
  sessionCompletedAt = null;
  sessionInterrupted = false;
  writeSessionMarker(clips.length ? 'active' : null);
  compat = clips.length > 0 ? analyzeCompatibility(clips) : null;
  updateModeDescription();
  hideResumeGate();
  const landing = resolveResumeLanding(session, count, { uiMode: currentUiMode });
  if (landing.uiMode === 'simple') {
    setEasyScreen(landing.easyScreen, false);
    const focusSlot =
      landing.focusedIndex !== null ? slots[landing.focusedIndex] : null;
    if (focusSlot && clips.some((c) => c.id === focusSlot.id)) {
      focusClip(focusSlot.id);
    } else {
      renderQueue();
    }
  } else {
    renderQueue();
  }
  // Persist refreshed metadata (durations, landing screen) right away.
  saveProjectNow();
  void logEvent({ event: 'queue_restored', context: { restored: count, total } });
  // A restored project can contain Dolby-audio clips (the original file was
  // located again; any earlier conversion only lived in memory). Offer the
  // audio fix once, now that the user is back in their project.
  const restored = slots.filter(
    (c): c is ClipMetadata => c !== null && clips.some((q) => q.id === c.id),
  );
  if (restored.some(needsDecodeFix)) {
    void offerDecodeFixInQueue(restored, 'restore');
  }
}

/*
 * Interruption bookkeeping. A clean exit clears the marker on pagehide; a
 * crash/kill/tab-discard never runs pagehide, so the marker survives and the
 * next visit knows the session was interrupted. Hiding the page flushes the
 * save and marks 'hidden' (cleared on return); dying while hidden therefore
 * also reads as interrupted, while a normal close clears it via pagehide.
 */
window.addEventListener('pagehide', () => {
  if (resumeGateOpen) return; // still deciding: leave the marker as evidence
  saveProjectNow();
  if (!isBusy && !activeCaptionJob) writeSessionMarker(null);
});
window.addEventListener('pageshow', (ev) => {
  if (ev.persisted && sessionArmed && clips.length > 0 && !sessionCompletedAt) {
    writeSessionMarker(isBusy || activeCaptionJob ? 'busy' : 'active');
  }
});
document.addEventListener('visibilitychange', () => {
  if (resumeGateOpen || !sessionArmed) return;
  if (document.visibilityState === 'hidden') {
    saveProjectNow();
    if (clips.length > 0 && !sessionCompletedAt) {
      writeSessionMarker(isBusy || activeCaptionJob ? 'busy' : 'hidden');
    }
  } else if (clips.length > 0 && !sessionCompletedAt) {
    writeSessionMarker(isBusy || activeCaptionJob ? 'busy' : 'active');
  }
});

// ---------- Thumbnail grab ----------

const frameTimes = new Map<string, number>();

function clampFrameTime(clip: ClipMetadata, t: number): number {
  return Math.min(Math.max(0, t), Math.max(0, clip.durationSec - 0.05));
}

async function saveFrame(
  clip: ClipMetadata,
  timeSec: number,
  format: ThumbnailFormat,
  statusEl: HTMLElement,
): Promise<void> {
  const name = thumbnailFileName(clip.name, timeSec, format);
  let handle: FileSystemFileHandle | null = null;
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      handle = await window.showSaveFilePicker({
        suggestedName: name,
        types: [
          format === 'png'
            ? { description: 'PNG image', accept: { 'image/png': ['.png'] } }
            : { description: 'JPEG image', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } },
        ],
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      handle = null;
    }
  }
  statusEl.textContent = 'Grabbing frame…';
  try {
    const blob = await grabFrame(clip.file, timeSec, format);
    if (handle) {
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
    } else {
      downloadBlob(blob, name);
    }
    statusEl.textContent = `Saved ${handle?.name ?? name}`;
    void logEvent({ event: 'thumbnail_saved', context: { format, bytes: blob.size } });
  } catch (err) {
    if (handle) await removeEmptyOutput(handle);
    statusEl.textContent = `Could not save the frame: ${err instanceof Error ? err.message : String(err)}`;
    void logError('thumbnail_error', err, 'grabFrame', { fileName: clip.name });
  }
}

// ---------- Batch: the saved intro/outro around many main videos ----------

interface DirectoryPickerWindow {
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
    id?: string;
  }) => Promise<FileSystemDirectoryHandle>;
}

batchBtn.addEventListener('click', async () => {
  if (isBusy) return;
  const [introSaved, outroSaved] = await Promise.all([
    loadPinnedSlot('intro', profileState.active),
    loadPinnedSlot('outro', profileState.active),
  ]);
  if (!introSaved && !outroSaved) {
    alert(
      `Batch export puts the saved intro and outro of the "${profileState.active}" profile around each video you pick.\n\nSave an intro or outro first: add it, then use the pin button on the clip.`,
    );
    return;
  }
  batchInput.value = '';
  batchInput.click();
});

batchInput.addEventListener('change', () => {
  const files = Array.from(batchInput.files ?? []);
  batchInput.value = '';
  if (files.length) void runBatch(files);
});

async function runBatch(files: File[]): Promise<void> {
  if (isBusy) return;
  // Pick where to save first, while the click still counts as a user gesture.
  let dir: FileSystemDirectoryHandle | null = null;
  const picker = (window as unknown as DirectoryPickerWindow).showDirectoryPicker;
  if (typeof picker === 'function') {
    try {
      dir = await picker.call(window, { mode: 'readwrite', id: 'clipjoin-batch' });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      void logError('batch_dir_picker_error', err, 'showDirectoryPicker');
      dir = null; // fall back to downloads
    }
  }

  const jobStart = performance.now();
  cancelCaptionJob(true);
  audioPreview.stop();
  setBusyState(true);
  renderQueue();
  await acquireWakeLock();
  progressBox.classList.add('active');
  chaptersBox.style.display = 'none';
  subtitlesBox.style.display = 'none';
  jobError.style.display = 'none';
  downloadFallbackBtn.style.display = 'none';
  cancelBtn.style.display = 'inline-flex';
  cancelBtn.disabled = false;
  progressCloseBtn.hidden = true;
  jobStatusLabel.textContent = 'Batch · reading files…';

  const outcomes: BatchOutcome[] = [];
  let cancelled = false;
  const taken = new Set<string>();
  // On-disk copies from large-file audio fixes; batch clips never enter the
  // queue, so their temp files are deleted when the batch ends.
  const batchTempNames = new Set<string>();
  const stamp = Date.now();
  try {
    const introSaved = await loadPinnedSlot('intro', profileState.active);
    const outroSaved = await loadPinnedSlot('outro', profileState.active);
    let intro = introSaved
      ? await probeVideoFile(introSaved.file, `batch-intro-${stamp}`, introSaved.fileHandle)
      : null;
    let outro = outroSaved
      ? await probeVideoFile(outroSaved.file, `batch-outro-${stamp}`, outroSaved.fileHandle)
      : null;
    // Asked once per batch, the first time a Dolby/undecodable clip blocks a job.
    let batchDecodeFixChoice: boolean | null = null;

    for (let k = 0; k < files.length; k++) {
      if (cancelBtn.disabled) {
        cancelled = true;
        break;
      }
      const file = files[k];
      jobStatusLabel.textContent = `Batch ${k + 1}/${files.length} · ${file.name}`;
      let fileName = file.name;
      let handle: FileSystemFileHandle | null = null;
      try {
        const main = await probeVideoFile(file, `batch-${stamp}-${k}`);
        const [job] = buildBatchJobs([main], intro, outro);

        // Dolby/undecodable audio in a batch job: ask once, convert on
        // device (video untouched where possible), reuse a converted
        // intro/outro for the remaining jobs. Declining leaves the job to
        // fail with the friendly preflight message below.
        const blockers = decodeBlockersForPlan(
          job.clips,
          selectedMode,
          analyzeCompatibility(job.clips),
          planOptions(),
        );
        if (blockers.length > 0) {
          if (batchDecodeFixChoice === null) {
            batchDecodeFixChoice = confirm(
              `Some batch videos use audio this browser can't decode (for example Dolby ec-3).\n\n` +
                `Convert just the audio to AAC on this device when needed? The video stays untouched. ` +
                `The first use downloads about ${FALLBACK_DOWNLOAD_MB} MB (then works offline).`,
            );
          }
          if (batchDecodeFixChoice) {
            for (const blocker of blockers) {
              const plan = planConvertPath({
                mode: chooseConvertMode(blocker),
                sizeBytes: blocker.sizeBytes,
                durationSec: blocker.durationSec,
                channels: blocker.channels,
                opfsAvailable: hasOpfsSupport(),
              });
              if (plan.path === 'blocked') continue;
              const abort = new AbortController();
              activeAbort = abort;
              try {
                const fresh = await convertClipForDecode(blocker, abort, (ratio, stage) => {
                  const pct = ratio === null ? '' : ` ${Math.round(ratio * 100)}%`;
                  jobStatusLabel.textContent =
                    `Batch ${k + 1}/${files.length} · ${stage}${pct} ${blocker.name}`;
                });
                if (fresh.opfsTempName) batchTempNames.add(fresh.opfsTempName);
                const idx = job.clips.findIndex((c) => c.id === blocker.id);
                if (idx >= 0) job.clips[idx] = fresh;
                if (intro && blocker.id.startsWith(intro.id)) {
                  intro = { ...fresh, id: intro.id };
                }
                if (outro && blocker.id.startsWith(outro.id)) {
                  outro = { ...fresh, id: outro.id };
                }
              } finally {
                if (activeAbort === abort) activeAbort = null;
              }
            }
          }
        }

        fileName = uniqueFileName(
          applyNamingTemplate(
            activeProfile().template,
            {
              main: main.name,
              intro: intro?.name ?? null,
              outro: outro?.name ?? null,
              profile: profileState.active,
              date: new Date(),
              clips: job.clips.length,
            },
            audioOnlySelected()
              ? (await chooseAudioOnlySpec(job.clips, selectedAudioFormat)).extension
              : selectedContainer,
          ),
          taken,
        );
        const jobCompat = analyzeCompatibility(job.clips);
        const problem = preflightMix(job.clips, selectedMode, jobCompat, planOptions());
        if (problem) throw new Error(problem);

        if (dir) {
          // Never overwrite a file that is already in the folder.
          while (
            await dir.getFileHandle(fileName).then(
              () => true,
              () => false,
            )
          )
            fileName = uniqueFileName(fileName, taken);
          handle = await dir.getFileHandle(fileName, { create: true });
        }
        // Cancel may have been pressed while this video was being read or named; no worker
        // existed then to receive it, so check before starting one.
        if (cancelBtn.disabled) throw new DOMException('Cancelled', 'AbortError');
        lastTrackedProgress = null;
        const result = await runMixInWorker(handle, fileName, () => undefined, job.clips);
        activeWorker?.terminate();
        activeWorker = null;
        if (!handle && result.blob) downloadBlob(result.blob, result.fileName);
        outcomes.push({ name: result.fileName, ok: true });
        void logEvent({
          event: 'batch_item_done',
          timings: {
            elapsedSec: Number(result.elapsedSec.toFixed(2)),
            bytesWritten: result.bytesWritten,
          },
          context: {
            fileName: file.name,
            usedMode: result.usedMode,
            streamedToDisk: result.streamedToDisk,
            inbandHeaders: Boolean(result.inbandHeaders),
            clipCount: job.clips.length,
            container: selectedContainer,
          },
        });
      } catch (err) {
        activeWorker?.terminate();
        activeWorker = null;
        if (handle) await removeEmptyOutput(handle);
        if (err instanceof DOMException && err.name === 'AbortError') {
          cancelled = true;
          break;
        }
        const message = classifyExportError(err).friendlyMessage;
        outcomes.push({ name: fileName, ok: false, message });
        void logError('batch_item_error', err, 'runBatch', {
          container: selectedContainer,
          mode: selectedMode,
        });
      }
    }
  } catch (err) {
    outcomes.push({
      name: 'intro/outro',
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    });
  } finally {
    for (const name of batchTempNames) void deleteOpfsConversion(name);
    cancelBtn.style.display = 'none';
    progressCloseBtn.hidden = false;
    jobStatusLabel.textContent = summarizeBatch(outcomes, cancelled);
    const pct = files.length ? (outcomes.length / files.length) * 100 : 0;
    progressFill.style.width = `${pct.toFixed(1)}%`;
    jobPctLabel.textContent = `${outcomes.length}/${files.length}`;
    jobStageLabel.textContent = dir
      ? `Saved to the "${dir.name}" folder.`
      : 'Saved to your Downloads folder.';
    const failed = outcomes.filter((o) => !o.ok);
    if (failed.length) {
      jobError.style.display = 'block';
      jobError.textContent = failed.map((o) => `${o.name}: ${o.message}`).join('\n');
    }
    setBusyState(false);
    await releaseWakeLock();
    renderQueue();
    void logEvent({
      event: 'batch_done',
      timings: { totalWallMs: Math.round(performance.now() - jobStart), fileCount: files.length },
      context: {
        saved: outcomes.filter((o) => o.ok).length,
        failed: failed.length,
        cancelled,
        toFolder: Boolean(dir),
        mode: selectedMode,
        container: selectedContainer,
      },
    });
  }
}

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function removeEmptyOutput(handle: FileSystemFileHandle): Promise<void> {
  try {
    const file = await handle.getFile();
    const removable = handle as FileSystemFileHandle & { remove?: () => Promise<void> };
    if (file.size === 0 && typeof removable.remove === 'function') {
      await removable.remove();
    }
  } catch {
    // Best effort only
  }
}

copyChaptersBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(chaptersText.textContent ?? '');
    copyChaptersBtn.textContent = 'Copied';
    setTimeout(() => {
      copyChaptersBtn.textContent = 'Copy';
    }, 1500);
  } catch {
    // Text is selectable as a fallback
  }
});

cancelBtn.addEventListener('click', () => {
  cancelBtn.disabled = true;
  if (activeWorker) {
    activeWorker.postMessage({ type: 'cancel' });
  }
  activeAbort?.abort();
});

/*
 * Accidental-tap guard: leaving Easy for Advanced asks first (unless the
 * user ticked "Don't ask again"). Returning to Easy is always instant.
 * The mode switch is hidden in the focused editor, so this never layers
 * over the no-scroll editor. Cancel leaves queue/screen/switch untouched.
 */
const ADVANCED_PROMPT_SKIP_KEY = 'cj-advanced-prompt-skip';
let advancedPromptOpen = false;

function advancedPromptSkipped(): boolean {
  try {
    return localStorage.getItem(ADVANCED_PROMPT_SKIP_KEY) === '1';
  } catch {
    return false;
  }
}

function closeAdvancedPrompt(confirmed: boolean): void {
  if (!advancedPromptOpen) return;
  advancedPromptOpen = false;
  if (confirmed && advancedPromptDontAsk.checked) {
    try {
      localStorage.setItem(ADVANCED_PROMPT_SKIP_KEY, '1');
    } catch {
      // ignore storage errors; the prompt will simply show again next time
    }
  }
  advancedPrompt.hidden = true;
  document.body.dataset.advancedPrompt = '';
  setBackgroundInert(false, 'advancedPrompt');
  if (confirmed) {
    applyUiMode('advanced', true);
    uiModeSegmented
      .querySelector<HTMLButtonElement>('.seg-btn[data-value="advanced"]')
      ?.focus({ preventScroll: true });
  } else {
    // Back to the switch, on the still-active Easy side.
    uiModeSegmented
      .querySelector<HTMLButtonElement>('.seg-btn[data-value="simple"]')
      ?.focus({ preventScroll: true });
  }
}

function openAdvancedPrompt(): void {
  advancedPromptOpen = true;
  advancedPromptDontAsk.checked = false;
  advancedPrompt.hidden = false;
  document.body.dataset.advancedPrompt = '1';
  setBackgroundInert(true, 'advancedPrompt');
  // Safe choice gets focus: an accidental tap + Enter stays in Easy.
  advancedPromptStayBtn.focus({ preventScroll: true });
}

advancedPromptStayBtn.addEventListener('click', () => closeAdvancedPrompt(false));
advancedPromptContinueBtn.addEventListener('click', () => closeAdvancedPrompt(true));
advancedPrompt.addEventListener('click', (ev) => {
  if (ev.target === advancedPrompt) closeAdvancedPrompt(false);
});
advancedPrompt.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    closeAdvancedPrompt(false);
    return;
  }
  if (ev.key !== 'Tab') return;
  const focusables = Array.from(
    advancedPrompt.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'),
  ).filter((el) => el.getClientRects().length > 0);
  if (focusables.length === 0) {
    ev.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (ev.shiftKey && document.activeElement === first) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && document.activeElement === last) {
    ev.preventDefault();
    first.focus();
  }
});

uiModeSegmented.addEventListener('click', (e) => {
  if (isBusy || advancedPromptOpen || successSheetOpen) return;
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('.seg-btn');
  if (!btn?.dataset.value) return;
  const val = btn.dataset.value as UiMode;
  if (val === currentUiMode) return;
  if (shouldPromptAdvanced(currentUiMode, val, advancedPromptSkipped())) {
    // Don't toggle the switch yet: Easy stays active until Continue.
    openAdvancedPrompt();
    return;
  }
  applyUiMode(val, true);
});
setupSegmented<MixMode>(modeSegmented, (val) => {
  selectedMode = val;
  updateModeDescription();
  updatePlanBadge();
  renderQueue();
});
setupSegmented<OutputContainer>(containerSegmented, (val) => {
  selectedContainer = val;
  updateNamePreview();
  updateModeDescription();
  updatePlanBadge();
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
setupSegmented<OutputKind>(outputKindSegmented, (val) => {
  setOutputKind(val);
  const mixLabel = mixBtn.querySelector('.mix-label');
  if (mixLabel && currentUiMode === 'advanced') {
    mixLabel.textContent = val === 'audio' ? 'Mix & Save Audio…' : 'Mix & Save Video…';
  }
});
easyOutputSwitch.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-output-kind]');
  if (!btn || btn.disabled) return;
  setOutputKind(btn.dataset.outputKind as OutputKind);
});
setupSegmented<AudioFormat>(audioFormatSegmented, (val) => {
  setAudioFormat(val);
});
easyAudioFormat.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-audio-format]');
  if (!btn || btn.disabled) return;
  setAudioFormat(btn.dataset.audioFormat as AudioFormat);
});
easyQuality.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-easy-quality]');
  if (!btn || btn.disabled) return;
  setEasyQuality(btn.dataset.easyQuality as EasyQualityChoice);
});

// Error reports carry only screen/mode context (never file names or
// personal details — see src/errorReport.ts).
setErrorReportContextProvider(() => ({
  uiMode: currentUiMode === 'simple' ? 'easy' : 'advanced',
  screen:
    currentUiMode === 'advanced'
      ? 'advanced'
      : easyScreen === 'format'
        ? 'start'
        : easyScreen === 'merge'
          ? 'preview'
          : easyScreen,
  outputKind: selectedOutputKind,
}));
initGlobalErrorHandlers();
initTheme();
initLogsModal();
initWakeLock(() => isBusy);
initInstallPrompt();
// Offline support is silent and adaptive (see src/offline.ts): registration
// timing is decided in the index.html boot script from connection/device
// speed, and updates apply in the background. No notification, ever.
initSilentOfflineUpdates();
updateEnvironmentBadges((gpu) => {
  gpuCaps = gpu;
});
applyUiMode(currentUiMode);
void refreshPinnedBar();
void offerRestore();
requestAnimationFrame(() => {
  delete document.documentElement.dataset.boot;
});
