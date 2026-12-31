/**
 * Shared, dependency-free helpers for the export failures users actually hit:
 * packet timestamps that step backwards at a GOP boundary, save-file write
 * failures, browser-storage quota exhaustion, decoder failures, and pinned
 * clip (IndexedDB) save failures.
 *
 * Everything here is pure so it can be unit-tested without a browser, and so
 * the worker, the main thread, and storage code all classify an error the
 * same way. User-facing copy is plain language: raw DOMException text is
 * never the primary message (the original error still goes to telemetry).
 */

export type ExportErrorKind = 'quota' | 'write' | 'decoder' | 'other';

export interface ClassifiedExportError {
  kind: ExportErrorKind;
  /** Plain-language message safe to show as the primary error text. */
  friendlyMessage: string;
  /** True when retrying (possibly to a different destination) can succeed. */
  retryable: boolean;
}

function errorName(err: unknown): string {
  if (err instanceof Error) return err.name || 'Error';
  if (err && typeof err === 'object' && 'name' in err) return String((err as { name: unknown }).name);
  return '';
}

export function errorMessageText(err: unknown): string {
  if (err instanceof Error) return err.message || String(err);
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object' && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return String(err);
}

const QUOTA_PATTERN =
  /quota|not enough (?:free )?(?:storage|space)|no space left|enospc|storage.*(?:full|exceeded)|exceed.*storage/i;
const WRITE_PATTERN =
  /could not be modified due to the state of the underlying filesystem|notwritable|no modification allowed|failed to write|write.*(?:failed|error)|(?:stream|writable).*locked|locked.*(?:stream|writable|file)|invalid state/i;
const DECODER_PATTERN =
  /decoder failure|video decode|audio decode|decode.*(?:failed|failure|error)|encodingerror|decodingerror/i;

/** True for the mediabunny GOP timestamp validation error (issue #29). */
export function isGopTimestampError(err: unknown): boolean {
  return /timestamps cannot be smaller than the largest timestamp of the previous gop/i.test(
    errorMessageText(err),
  );
}

export function classifyExportError(
  err: unknown,
  opts: { codec?: string | null } = {},
): ClassifiedExportError {
  const name = errorName(err);
  const message = errorMessageText(err);

  if (name === 'QuotaExceededError' || QUOTA_PATTERN.test(message)) {
    return {
      kind: 'quota',
      friendlyMessage:
        'Not enough storage space to finish this export. Free up space, choose a save ' +
        'location on a drive with room, or export at a smaller quality, then try again. ' +
        'Your clips and edits are unchanged.',
      retryable: true,
    };
  }

  if (name === 'EncodingError' || name === 'DecodingError' || DECODER_PATTERN.test(message)) {
    const codec = opts.codec?.trim();
    return {
      kind: 'decoder',
      friendlyMessage:
        `This browser's decoder stopped while reading${codec ? ` the ${codec} video` : ' this clip'}. ` +
        'Try again with the software decoder, convert the clip on this device, or use ' +
        'Lossless mode if your clips already match. Your clips and edits are unchanged.',
      retryable: true,
    };
  }

  if (
    name === 'NoModificationAllowedError' ||
    name === 'NotWritableError' ||
    WRITE_PATTERN.test(message)
  ) {
    return {
      kind: 'write',
      friendlyMessage:
        "ClipJoin couldn't write to the chosen save file — it may be locked by another " +
        'app, moved, or on a disconnected drive. Choose a different save place and try ' +
        'again; your clips and edits are unchanged.',
      retryable: true,
    };
  }

  // Already-plain app errors (preflight, codec help, …) keep their wording;
  // raw DOMExceptions from the platform get a generic plain message instead.
  const isDomException =
    (typeof DOMException !== 'undefined' && err instanceof DOMException) ||
    (/^[A-Z][A-Za-z]*Error$/.test(name) && name !== 'Error' && name !== 'TypeError');
  return {
    kind: 'other',
    friendlyMessage: isDomException
      ? 'The export could not be completed. Your clips and edits are unchanged — please try again.'
      : message,
    retryable: false,
  };
}

/**
 * Monotonic timestamp guard for packet-copy (issue #29).
 *
 * Mediabunny requires every packet in a GOP to carry a timestamp at least as
 * large as the largest timestamp of the previous GOP. Some sources (edit
 * lists, rounding at trim points) emit a key packet a frame or two *before*
 * the previous GOP's largest presentation timestamp, which used to abort the
 * whole export at ~57%.
 *
 * The guard shifts the entire offending GOP forward by exactly the deficit,
 * preserving the relative B-frame presentation offsets inside the GOP and
 * every packet duration. The shift is typically one frame (≤40 ms), so A/V
 * sync is not perceptibly affected, and later GOPs re-derive their shift
 * from the adjusted maximum, so timestamps can never step backwards.
 */
export class GopTimestampGuard {
  private previousGopMax = Number.NEGATIVE_INFINITY;
  private currentGopMax = Number.NEGATIVE_INFINITY;
  private shift = 0;
  /** Number of GOPs that needed shifting (for telemetry/diagnostics). */
  shiftedGops = 0;

  /** Adjust one packet timestamp. Call in decode order, key packets first in their GOP. */
  next(timestamp: number, isKeyPacket: boolean): number {
    if (isKeyPacket) {
      if (this.currentGopMax !== Number.NEGATIVE_INFINITY) {
        this.previousGopMax = Math.max(this.previousGopMax, this.currentGopMax);
      }
      this.currentGopMax = Number.NEGATIVE_INFINITY;
      this.shift =
        this.previousGopMax === Number.NEGATIVE_INFINITY
          ? 0
          : Math.max(0, this.previousGopMax - timestamp);
      if (this.shift > 0) this.shiftedGops++;
    }
    const adjusted = timestamp + this.shift;
    if (adjusted > this.currentGopMax) this.currentGopMax = adjusted;
    return adjusted;
  }
}

export type ExportStorageTarget = 'picker-file' | 'browser-storage' | 'memory-download';

export interface StorageQuotaDecision {
  ok: boolean;
  /** Free bytes in browser storage, or null when unknown / not applicable. */
  freeBytes: number | null;
  /** Plain-language block reason when ok is false. */
  message?: string;
}

/**
 * Decide whether an export fits in browser storage before it starts
 * (issue #22). A file chosen through the save picker lives on the user's
 * disk, so the browser-storage quota does not apply and never blocks.
 * Unknown quota/usage never blocks either — the write itself will surface a
 * (now friendly) quota error if it truly cannot fit.
 */
export function storageQuotaDecision(input: {
  estimatedBytes: number;
  quota?: number;
  usage?: number;
  target: ExportStorageTarget;
}): StorageQuotaDecision {
  if (input.target === 'picker-file') return { ok: true, freeBytes: null };
  const { quota, usage } = input;
  if (
    quota === undefined ||
    usage === undefined ||
    !Number.isFinite(quota) ||
    !Number.isFinite(usage) ||
    quota <= 0
  ) {
    return { ok: true, freeBytes: null };
  }
  const freeBytes = Math.max(0, quota - usage);
  // Small headroom for container index/metadata the estimate doesn't model.
  const required = input.estimatedBytes * 1.05;
  if (required <= freeBytes) return { ok: true, freeBytes };
  return {
    ok: false,
    freeBytes,
    message:
      'Not enough free browser storage for this export. Free up space, save directly ' +
      'to a file (Chrome/Edge save dialog), or export at a smaller quality, then try again.',
  };
}

export type PinSaveFailureReason =
  | 'quota'
  | 'private-or-blocked'
  | 'abort'
  | 'too-large'
  | 'unknown';

export interface ClassifiedPinSaveError {
  reason: PinSaveFailureReason;
  friendlyMessage: string;
  /** True for transient failures worth one automatic retry. */
  transient: boolean;
}

/** Classify an IndexedDB pinned-clip save failure (issue #20). */
export function classifyPinSaveError(
  err: unknown,
  slot: 'intro' | 'outro',
): ClassifiedPinSaveError {
  const name = errorName(err);
  const message = errorMessageText(err);
  const label = slot === 'intro' ? 'intro' : 'outro';

  if (/only files under 180 MB can be pinned/i.test(message)) {
    return { reason: 'too-large', friendlyMessage: message, transient: false };
  }
  if (name === 'QuotaExceededError' || QUOTA_PATTERN.test(message)) {
    return {
      reason: 'quota',
      friendlyMessage:
        `Not enough browser storage to save this ${label}. Free up space, remove a saved ` +
        'intro/outro you no longer need, or pin a smaller file, then try again.',
      transient: false,
    };
  }
  if (
    name === 'SecurityError' ||
    name === 'InvalidStateError' ||
    /indexeddb|private|blocked|not allowed|permission/i.test(message)
  ) {
    return {
      reason: 'private-or-blocked',
      friendlyMessage:
        `This browser blocked saving the ${label} (private/incognito mode and some ` +
        'privacy settings prevent it). Try a normal browser window, then pin it again.',
      transient: name === 'InvalidStateError',
    };
  }
  if (name === 'AbortError') {
    return {
      reason: 'abort',
      friendlyMessage: `Saving the ${label} was interrupted. Please try pinning it again.`,
      transient: true,
    };
  }
  return {
    reason: 'unknown',
    friendlyMessage: `Couldn't save this ${label} for next time. Your clip is still in the ` +
      'queue — please try pinning it again.',
    transient: name === 'UnknownError',
  };
}
