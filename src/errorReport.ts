/**
 * Privacy-tight error reports: the ONLY shape that may leave the device.
 *
 * Shared by the client (src/telemetry.ts, which builds reports) and the
 * server (api/log.ts, which re-scrubs and re-whitelists everything because
 * it must never trust the client). Pure functions only — no DOM, no storage.
 *
 * A report contains the error itself plus coarse, non-identifying facts:
 * app version/build, screen + UI mode, coarse browser/OS class, and a
 * whitelist of numeric/enum context (codec, container, dimensions, counts).
 * It never contains file names/titles, IP/geo, session ids, full user-agent
 * strings, or free-form context.
 */

export interface ErrorReportError {
  name: string;
  message: string;
  stack?: string;
  source?: string;
}

export interface ErrorReport {
  event: string;
  level: 'error';
  appVersion: string;
  build: string;
  browserClass: string;
  context: Record<string, string | number | boolean | null>;
  timings: Record<string, number>;
  error: ErrorReportError;
  /** How many times this exact error was seen on-device before sending. */
  occurrences: number;
}

const MEDIA_EXTENSIONS =
  'mp4|m4v|mov|mkv|webm|avi|mts|m2ts|3gp|flv|wmv|mp3|m4a|aac|wav|wave|ogg|oga|opus|flac|aif|aiff|wma';

/**
 * Scrub personal details out of free text (error messages, stacks, sources):
 * known file names, media file names, folder paths, file:// and query-string
 * URLs, and long token-like strings. App asset URLs in stack traces (no
 * query, no media extension) survive so stacks stay useful.
 */
export function scrubErrorText(value: string, sensitiveNames: Iterable<string> = []): string {
  let out = value;

  // Exact known names first (full name, then base name), longest first so a
  // full "My Holiday Trip.mp4" is eaten before its base "My Holiday Trip".
  const names = Array.from(sensitiveNames)
    .filter((n) => n.length >= 3)
    .sort((a, b) => b.length - a.length);
  for (const name of names) {
    if (out.includes(name)) out = out.split(name).join('<file>');
  }

  out = out
    // file:// URLs (often embed the user's folder layout + title).
    .replace(/file:\/\/[^\s'"`)<>]+/gi, '<file>')
    // http(s) URLs: drop query/fragment (tokens, signed params). If the path
    // itself names a media file, drop the whole URL.
    .replace(/https?:\/\/[^\s'"`)<>]+/gi, (url) => {
      const path = url.split(/[?#]/)[0];
      return new RegExp(`\\.(${MEDIA_EXTENSIONS})$`, 'i').test(path) ? '<file>' : path;
    })
    // Windows paths: C:\Users\Name\Videos\Trip.mp4, UNC \\server\share\...
    .replace(/[A-Za-z]:\\[^\s'"`)<>]+/g, '<file>')
    .replace(/\\\\[^\s'"`)<>]+/g, '<file>')
    // POSIX paths under user/device roots: /home/name/..., /storage/emulated/0/...
    .replace(
      /\/(?:home|Users|storage|sdcard|data|private|var|tmp|mnt|media|Volumes|root)\/[^\s'"`)<>]*/g,
      '<file>',
    )
    // Any remaining path-like string ending in a media extension.
    .replace(new RegExp(`[^\\s'"\`:()<>]*\\/[^\\s'"\`:()<>]*\\.(${MEDIA_EXTENSIONS})\\b`, 'gi'), '<file>')
    // Quoted media file names (titles with spaces live inside quotes).
    .replace(new RegExp(`(['"\`])[^'"\`\\n]*\\.(${MEDIA_EXTENSIONS})\\1`, 'gi'), '<file>')
    // Bare media file names.
    .replace(new RegExp(`[^\\s/\\\\'"\`:()<>]+\\.(${MEDIA_EXTENSIONS})\\b`, 'gi'), '<file>')
    // Long hex / token-like strings (ids, signed params, hashes of names).
    .replace(/\b[0-9a-f]{24,}\b/gi, '<id>')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '<id>');

  return out;
}

/** Coarse browser/OS class from a UA string. Never store the UA itself. */
export function coarseBrowserClass(userAgent: string | null | undefined): string {
  const ua = userAgent ?? '';
  const os = /Android/i.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/i.test(ua)
      ? 'iOS'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Macintosh|Mac OS X/i.test(ua)
          ? 'macOS'
          : /CrOS/i.test(ua)
            ? 'ChromeOS'
            : /Linux/i.test(ua)
              ? 'Linux'
              : 'Unknown OS';
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /OPR\/|Opera/i.test(ua)
      ? 'Opera'
      : /SamsungBrowser/i.test(ua)
        ? 'Samsung Internet'
        : /Firefox\//i.test(ua)
          ? 'Firefox'
          : /Chrome\/|Chromium\/|CriOS/i.test(ua)
            ? 'Chrome'
            : /Safari\//i.test(ua)
              ? 'Safari'
              : 'Unknown browser';
  return `${browser} ${os}`;
}

/**
 * Context keys allowed off-device. Everything else (file names, GPU adapter
 * names, viewport sizes, free-form strings) is dropped, on both sides.
 */
const CONTEXT_KEYS = new Set([
  'uiMode',
  'screen',
  'outputKind',
  'mode',
  'container',
  'quality',
  'resolution',
  'fps',
  'format',
  'slot',
  'backend',
  'modelId',
  'context',
  'audioCodec',
  'videoCodec',
  'codec',
  'lastPhase',
  'lastStage',
  'clipCount',
  'count',
  'total',
  'restored',
  'width',
  'height',
  'channels',
  'sampleRate',
  'hasIntro',
  'hasOutro',
  'hasSaveHandle',
  'trimmed',
  'hardwareReady',
  'diskStream',
  'fileSizeBucket',
  'durationBucket',
]);

const SAFE_ENUM = /^[A-Za-z0-9][A-Za-z0-9 ._+\-/]{0,47}$/;

export function sizeBucket(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown';
  const mb = bytes / (1024 * 1024);
  if (mb < 10) return '<10MB';
  if (mb < 100) return '10-100MB';
  if (mb < 500) return '100-500MB';
  if (mb < 1024) return '500MB-1GB';
  if (mb < 2048) return '1-2GB';
  return '>2GB';
}

export function durationBucket(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return 'unknown';
  if (seconds < 60) return '<1min';
  if (seconds < 600) return '1-10min';
  if (seconds < 3600) return '10-60min';
  return '>1h';
}

/** Whitelist + scrub a context object. Raw sizes/durations become buckets. */
export function whitelistContext(
  context: Record<string, unknown> | null | undefined,
  sensitiveNames: Iterable<string> = [],
): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  if (!context || typeof context !== 'object') return out;

  for (const [key, value] of Object.entries(context)) {
    // Exact file size / duration are near-identifiers; bucket them instead.
    if ((key === 'fileSize' || key === 'bytes') && typeof value === 'number') {
      out.fileSizeBucket = sizeBucket(value);
      continue;
    }
    if ((key === 'duration' || key === 'durationSec') && typeof value === 'number') {
      out.durationBucket = durationBucket(value);
      continue;
    }
    if (!CONTEXT_KEYS.has(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = Math.round(value * 100) / 100;
    } else if (typeof value === 'boolean' || value === null) {
      out[key] = value;
    } else if (typeof value === 'string') {
      const scrubbed = scrubErrorText(value, sensitiveNames).trim();
      if (SAFE_ENUM.test(scrubbed)) out[key] = scrubbed;
    }
    // Arrays/objects/nested values never leave the device.
  }
  return out;
}

/** Timings: numeric values with plain keys only. */
export function whitelistTimings(
  timings: Record<string, unknown> | null | undefined,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!timings || typeof timings !== 'object') return out;
  for (const [key, value] of Object.entries(timings)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)) continue;
    if (typeof value === 'number' && Number.isFinite(value)) {
      out[key] = Math.round(value * 100) / 100;
    }
  }
  return out;
}

function truncate(value: string, maxLen: number): string {
  return value.length > maxLen ? `${value.slice(0, maxLen)}…` : value;
}

export interface ErrorReportInput {
  event: string;
  appVersion?: string;
  build?: string;
  browserClass?: string;
  context?: Record<string, unknown> | null;
  timings?: Record<string, unknown> | null;
  error?: { name?: string; message?: string; stack?: string; source?: string } | null;
  occurrences?: number;
}

/** Build the exact payload that may be sent/stored. Used by client AND server. */
export function buildErrorReport(
  input: ErrorReportInput,
  sensitiveNames: Iterable<string> = [],
): ErrorReport {
  const event = /^[a-z][a-z0-9_]{2,47}$/.test(input.event) ? input.event : 'unknown_error';
  const err = input.error ?? {};
  return {
    event,
    level: 'error',
    appVersion: truncate(scrubErrorText(String(input.appVersion ?? 'unknown')), 32),
    build: truncate(scrubErrorText(String(input.build ?? 'unknown')), 48),
    browserClass: truncate(scrubErrorText(String(input.browserClass ?? 'Unknown browser Unknown OS')), 48),
    context: whitelistContext(input.context, sensitiveNames),
    timings: whitelistTimings(input.timings),
    error: {
      name: truncate(scrubErrorText(String(err.name ?? 'Error'), sensitiveNames), 80),
      message: truncate(scrubErrorText(String(err.message ?? 'Unknown error'), sensitiveNames), 600),
      ...(err.stack
        ? { stack: truncate(scrubErrorText(String(err.stack), sensitiveNames), 1800) }
        : {}),
      ...(err.source
        ? { source: truncate(scrubErrorText(String(err.source), sensitiveNames), 120) }
        : {}),
    },
    occurrences: Math.max(1, Math.min(999, Math.floor(input.occurrences ?? 1) || 1)),
  };
}

/** Stable fingerprint for dedupe (numbers/hex ids in the message ignored). */
export function errorReportFingerprint(report: Pick<ErrorReport, 'event' | 'error'>): string {
  const normalizedMsg = (report.error.message ?? 'unknown')
    .replace(/[0-9a-f]{8,}/gi, '#')
    .replace(/\d+/g, '#')
    .slice(0, 140);
  const input = `${report.event}|${report.error.name ?? 'Error'}|${normalizedMsg}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/* ---------------- Offline queue (pure helpers; storage lives in telemetry) ---------------- */

export interface QueuedErrorReport {
  fingerprint: string;
  report: ErrorReport;
  queuedAt: number;
  attempts: number;
  nextAttemptAt: number;
}

export const ERROR_QUEUE_CAP = 50;

/**
 * Add a report to the queue. Same fingerprint already queued -> bump its
 * occurrence count instead of adding a duplicate. Over cap -> oldest drops.
 */
export function enqueueErrorReport(
  queue: QueuedErrorReport[],
  report: ErrorReport,
  now: number,
  cap: number = ERROR_QUEUE_CAP,
): QueuedErrorReport[] {
  const fingerprint = errorReportFingerprint(report);
  const existing = queue.find((item) => item.fingerprint === fingerprint);
  if (existing) {
    return queue.map((item) =>
      item === existing
        ? {
            ...item,
            report: {
              ...item.report,
              occurrences: Math.min(999, item.report.occurrences + report.occurrences),
            },
          }
        : item,
    );
  }
  const next = [...queue, { fingerprint, report, queuedAt: now, attempts: 0, nextAttemptAt: now }];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

/** Backoff between send attempts: 30s, 1m, 2m, ... capped at 30m. */
export function nextRetryDelayMs(attempts: number): number {
  return Math.min(30 * 60 * 1000, 30 * 1000 * 2 ** Math.max(0, attempts));
}

/** Whether a queued item may be attempted now. */
export function isQueueItemDue(item: QueuedErrorReport, now: number): boolean {
  return item.nextAttemptAt <= now;
}

/**
 * What to do after a send attempt: 2xx = sent; 429/5xx/network = retry with
 * backoff; other 4xx = the report itself is unacceptable, drop it so one
 * poison report can't block the queue forever.
 */
export function sendOutcome(status: number | null): 'sent' | 'retry' | 'drop' {
  if (status !== null && status >= 200 && status < 300) return 'sent';
  if (status === null || status === 429 || status >= 500) return 'retry';
  return 'drop';
}
