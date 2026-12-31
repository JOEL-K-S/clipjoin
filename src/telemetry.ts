import {
  buildErrorReport,
  coarseBrowserClass,
  enqueueErrorReport,
  errorReportFingerprint,
  isQueueItemDue,
  nextRetryDelayMs,
  scrubErrorText,
  sendOutcome,
  type ErrorReport,
  type QueuedErrorReport,
} from './errorReport';

export type LogLevel = 'info' | 'warn' | 'error';

export interface DiagnosticEntry {
  id: string;
  clientTime: string;
  sessionId: string;
  event: string;
  level: LogLevel;
  timings?: Record<string, number | string | boolean | null>;
  context?: Record<string, unknown>;
  error?: {
    name: string;
    message: string;
    stack?: string;
    source?: string;
  };
  syncedToServer: boolean;
}

const STORAGE_KEY = 'cj-diagnostics-v1';
const MAX_LOGS = 250;
const SESSION_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

type Listener = () => void;

// File names are personal data. Local diagnostics keep them (they never leave the
// device), but anything sent to /api/log is scrubbed of them first.
const sensitiveNames = new Set<string>();
const NAME_KEYS = /^(fileName|clipName|referenceName|refClipName|suggestedFileName)$/i;

export function registerSensitiveName(fileName: string): void {
  if (!fileName) return;
  sensitiveNames.add(fileName);
  const base = fileName.replace(/\.[^.]+$/, '');
  if (base.length >= 3) sensitiveNames.add(base);
}

function redactString(value: string): string {
  return scrubErrorText(value, sensitiveNames);
}

export function redactForServer<T>(value: T): T {
  if (typeof value === 'string') return redactString(value) as T;
  if (Array.isArray(value)) return value.map((v) => redactForServer(v)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (NAME_KEYS.test(key) && typeof v === 'string') continue;
      out[key] = redactForServer(v);
    }
    return out as T;
  }
  return value;
}
const listeners = new Set<Listener>();
let logs: DiagnosticEntry[] = loadStoredLogs();
let globalErrorsBound = false;

function loadStoredLogs(): DiagnosticEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_LOGS) : [];
  } catch {
    return [];
  }
}

function saveStoredLogs(): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(logs.slice(0, MAX_LOGS)));
  } catch {
    // Ignore storage quota errors
  }
}

function notify(): void {
  listeners.forEach((fn) => fn());
}

export function subscribeLogs(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLogs(): readonly DiagnosticEntry[] {
  return logs;
}

export function getErrorCount(): number {
  return logs.filter((entry) => entry.level === 'error').length;
}

export function getSessionId(): string {
  return SESSION_ID;
}

export function clearLogs(): void {
  logs = [];
  saveStoredLogs();
  clearErrorQueue();
  notify();
}

export function exportLogsJson(): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      sessionId: SESSION_ID,
      entries: logs,
    },
    null,
    2,
  );
}

export function serializeError(
  err: unknown,
  source?: string,
): { name: string; message: string; stack?: string; source?: string } {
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

const SEND_KEY = 'cj-send-diagnostics';
let sendOverride: boolean | null = null;

/**
 * Whether error reports are sent to /api/log. On by default, except for browsers that send
 * Global Privacy Control. Info/warn/error logs are always kept locally for the Logs panel.
 */
export function isServerDiagnosticsEnabled(): boolean {
  if (sendOverride !== null) return sendOverride;
  try {
    const v = localStorage.getItem(SEND_KEY);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch {
    // fall through to the default
  }
  const nav = typeof navigator !== 'undefined' ? (navigator as { globalPrivacyControl?: boolean }) : null;
  return !nav?.globalPrivacyControl;
}

export function setServerDiagnosticsEnabled(on: boolean): void {
  sendOverride = on; // applies now even if storage is unavailable
  try {
    localStorage.setItem(SEND_KEY, on ? '1' : '0');
  } catch {
    // not remembered across visits
  }
  if (!on) {
    // Turning reporting off also forgets anything queued while offline.
    clearErrorQueue();
    notify();
  } else {
    void flushErrorQueue();
  }
}

/* ---- Privacy-tight error reports (see src/errorReport.ts) ---- */

// Injected by Vite (vite.config.ts): package version + build date/commit.
function appVersion(): string {
  return typeof __CLIPJOIN_VERSION__ === 'string' ? __CLIPJOIN_VERSION__ : 'dev';
}
function buildId(): string {
  return typeof __CLIPJOIN_BUILD__ === 'string' ? __CLIPJOIN_BUILD__ : 'dev';
}

/** Screen/mode context, supplied by main.ts so telemetry stays decoupled. */
let reportContextProvider: (() => Record<string, unknown>) | null = null;
export function setErrorReportContextProvider(
  provider: () => Record<string, unknown>,
): void {
  reportContextProvider = provider;
}

function buildReportForEntry(entry: DiagnosticEntry): ErrorReport {
  let uiContext: Record<string, unknown> = {};
  try {
    uiContext = reportContextProvider?.() ?? {};
  } catch {
    uiContext = {};
  }
  return buildErrorReport(
    {
      event: entry.event,
      appVersion: appVersion(),
      build: buildId(),
      browserClass: coarseBrowserClass(
        typeof navigator !== 'undefined' ? navigator.userAgent : null,
      ),
      // UI context first: explicit event context wins on shared keys.
      context: { ...uiContext, ...(entry.context ?? {}) },
      timings: entry.timings ?? null,
      error: entry.error ?? null,
    },
    sensitiveNames,
  );
}

/* ---- Offline queue: errors wait on-device until a connection returns ---- */

const QUEUE_KEY = 'cj-error-queue-v1';
let errorQueue: QueuedErrorReport[] = loadErrorQueue();
let flushing = false;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function loadErrorQueue(): QueuedErrorReport[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is QueuedErrorReport =>
        Boolean(item) &&
        typeof item === 'object' &&
        typeof (item as QueuedErrorReport).fingerprint === 'string' &&
        Boolean((item as QueuedErrorReport).report),
    );
  } catch {
    return [];
  }
}

function saveErrorQueue(): void {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(errorQueue));
  } catch {
    // Storage full/unavailable: queued reports are best-effort.
  }
}

function clearErrorQueue(): void {
  errorQueue = [];
  saveErrorQueue();
}

export function getQueuedErrorCount(): number {
  return errorQueue.length;
}

function scheduleFlush(delayMs: number): void {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = setTimeout(() => {
    flushTimer = null;
    void flushErrorQueue();
  }, delayMs);
}

/**
 * Send queued error reports, oldest first, a few at a time. Respects the
 * opt-out/GPC switch at flush time; failures back off exponentially.
 * Returns the fingerprints that were delivered.
 */
export async function flushErrorQueue(): Promise<Set<string>> {
  const sent = new Set<string>();
  if (flushing || errorQueue.length === 0) return sent;
  if (!isServerDiagnosticsEnabled()) return sent;
  if (typeof navigator !== 'undefined' && (navigator.webdriver || !navigator.onLine)) {
    return sent;
  }
  flushing = true;
  try {
    let attempted = 0;
    for (const item of [...errorQueue]) {
      if (attempted >= 10) break;
      if (!isQueueItemDue(item, Date.now())) continue;
      if (!isServerDiagnosticsEnabled()) break;
      attempted += 1;
      let status: number | null = null;
      try {
        const res = await fetch('/api/log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          keepalive: true,
          body: JSON.stringify(item.report),
        });
        status = res.status;
      } catch {
        status = null; // network failure: retry later
      }
      const outcome = sendOutcome(status);
      if (outcome === 'sent') {
        sent.add(item.fingerprint);
        errorQueue = errorQueue.filter((q) => q.fingerprint !== item.fingerprint);
      } else if (outcome === 'drop') {
        errorQueue = errorQueue.filter((q) => q.fingerprint !== item.fingerprint);
      } else {
        errorQueue = errorQueue.map((q) =>
          q.fingerprint === item.fingerprint
            ? {
                ...q,
                attempts: q.attempts + 1,
                nextAttemptAt: Date.now() + nextRetryDelayMs(q.attempts),
              }
            : q,
        );
        break; // connection is likely down; don't hammer it
      }
      saveErrorQueue();
    }
  } finally {
    flushing = false;
    saveErrorQueue();
    if (errorQueue.length > 0 && isServerDiagnosticsEnabled()) {
      const nextDue = Math.min(...errorQueue.map((q) => q.nextAttemptAt));
      scheduleFlush(Math.max(1000, nextDue - Date.now()));
    }
    notify();
  }
  return sent;
}

export async function logEvent(params: {
  event: string;
  level?: LogLevel;
  timings?: Record<string, number | string | boolean | null>;
  context?: Record<string, unknown>;
  error?: { name: string; message: string; stack?: string; source?: string };
  skipServer?: boolean;
}): Promise<void> {
  const entry: DiagnosticEntry = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    clientTime: new Date().toISOString(),
    sessionId: SESSION_ID,
    event: params.event,
    level: params.level ?? (params.error ? 'error' : 'info'),
    timings: params.timings,
    context: params.context,
    error: params.error,
    syncedToServer: false,
  };

  logs = [entry, ...logs].slice(0, MAX_LOGS);
  saveStoredLogs();
  notify();

  const isAutomated = typeof navigator !== 'undefined' && navigator.webdriver === true;
  if (entry.level !== 'error' || params.skipServer || isAutomated) {
    return;
  }
  // Opted out (toggle or Global Privacy Control): don't even queue.
  if (!isServerDiagnosticsEnabled()) return;

  // Queue first (works offline), then try to flush immediately. Only the
  // privacy-tight report shape is queued/sent — never the raw entry.
  const report = buildReportForEntry(entry);
  errorQueue = enqueueErrorReport(errorQueue, report, Date.now());
  saveErrorQueue();
  notify();
  const sent = await flushErrorQueue();
  if (sent.has(errorReportFingerprint(report))) {
    entry.syncedToServer = true;
    saveStoredLogs();
    notify();
  }
}

export function logError(
  event: string,
  err: unknown,
  source: string,
  context?: Record<string, unknown>,
  timings?: Record<string, number | string | boolean | null>,
): Promise<void> {
  return logEvent({
    event,
    level: 'error',
    error: serializeError(err, source),
    context,
    timings,
  });
}

export function initGlobalErrorHandlers(): void {
  if (globalErrorsBound || typeof window === 'undefined') return;
  globalErrorsBound = true;

  window.addEventListener('error', (ev) => {
    const source = ev.filename ? `${ev.filename}:${ev.lineno}:${ev.colno}` : 'window.error';
    void logError('uncaught_error', ev.error ?? ev.message ?? 'Unknown window error', source);
  });

  window.addEventListener('unhandledrejection', (ev) => {
    void logError('unhandled_rejection', ev.reason ?? 'Unhandled Promise rejection', 'promise');
  });

  // Errors queued while offline go out when a connection returns, and any
  // queue left from a previous visit flushes shortly after startup.
  window.addEventListener('online', () => {
    void flushErrorQueue();
  });
  scheduleFlush(3000);
}
