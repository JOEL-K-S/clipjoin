export type LogLevel = 'info' | 'warn' | 'error';

export interface TelemetryNetworkInfo {
  ip: string;
  country: string | null;
  region: string | null;
  city: string | null;
  receivedAt: string;
}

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
const FILE_LIKE = /[^\s/\\'"`:()<>]+\.(mp4|m4v|mov|mkv|webm|avi|mts|m2ts|3gp|flv|wmv)\b/gi;

export function registerSensitiveName(fileName: string): void {
  if (!fileName) return;
  sensitiveNames.add(fileName);
  const base = fileName.replace(/\.[^.]+$/, '');
  if (base.length >= 3) sensitiveNames.add(base);
}

function redactString(value: string): string {
  let out = value;
  const names = Array.from(sensitiveNames).sort((a, b) => b.length - a.length);
  for (const name of names) {
    if (out.includes(name)) out = out.split(name).join('<file>');
  }
  return out.replace(FILE_LIKE, '<file>');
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
let networkInfo: TelemetryNetworkInfo | null = null;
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

export function getNetworkInfo(): TelemetryNetworkInfo | null {
  return networkInfo;
}

export function getSessionId(): string {
  return SESSION_ID;
}

export function clearLogs(): void {
  logs = [];
  saveStoredLogs();
  notify();
}

export function exportLogsJson(): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      sessionId: SESSION_ID,
      network: networkInfo,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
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
 * Whether diagnostics are sent to /api/log. On by default, except for browsers that send
 * Global Privacy Control. Logs are always kept locally for the Logs panel either way.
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
  if (
    params.skipServer ||
    !isServerDiagnosticsEnabled() ||
    (isAutomated && params.event === 'session_start') ||
    (typeof navigator !== 'undefined' && !navigator.onLine)
  ) {
    return;
  }

  try {
    const res = await fetch('/api/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify(
        redactForServer({
          event: entry.event,
          level: entry.level,
          sessionId: entry.sessionId,
          clientTime: entry.clientTime,
          timings: entry.timings,
          context: entry.context,
          error: entry.error,
        }),
      ),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        ok?: boolean;
        ip?: string;
        receivedAt?: string;
        geo?: { country?: string | null; region?: string | null; city?: string | null };
      };
      if (data.ip) {
        networkInfo = {
          ip: data.ip,
          country: data.geo?.country ?? null,
          region: data.geo?.region ?? null,
          city: data.geo?.city ?? null,
          receivedAt: data.receivedAt ?? new Date().toISOString(),
        };
      }
      entry.syncedToServer = true;
      saveStoredLogs();
      notify();
    }
  } catch {
    // Silent failure when running locally without /api/log or when offline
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
}
