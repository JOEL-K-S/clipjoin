import {
  classifyPinSaveError,
  storageQuotaDecision,
  type PinSaveFailureReason,
} from './engine/exportErrors';
import type { SavedSession } from './session';
import type { ClipMetadata } from './types';

export type PinnedSlot = 'intro' | 'outro';

/** Profile that existing (pre-profile) saved intros/outros belong to. */
export const DEFAULT_PROFILE = 'Default';

interface StoredPinRecord {
  /** Record key: "<profile>::<slot>", or a bare slot for records saved before profiles existed. */
  slot: string;
  name: string;
  fileHandle?: FileSystemFileHandle;
  file?: File;
  savedAt: number;
}

const DB_NAME = 'video-mixing-storage';
const DB_VERSION = 1;
const STORE_NAME = 'pinned_clips';
const MAX_FALLBACK_FILE_BYTES = 180 * 1024 * 1024; // 180 MB cap when no FileSystemFileHandle exists

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'slot' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
    // Another tab holding an old version open can block us indefinitely;
    // surface it as a (transient) blocked-storage failure instead of hanging.
    req.onblocked = () =>
      reject(new DOMException('IndexedDB open blocked by another tab', 'InvalidStateError'));
  });
}

/**
 * A pinned-clip save failure with a plain-language message and a machine
 * readable reason for telemetry (issue #20). The original platform error is
 * kept as `cause` for logs; it is never shown to the user as-is.
 */
export class PinSaveError extends Error {
  readonly reason: PinSaveFailureReason;
  constructor(slot: PinnedSlot, cause: unknown) {
    const classified = classifyPinSaveError(cause, slot);
    super(classified.friendlyMessage, { cause });
    this.name = 'PinSaveError';
    this.reason = classified.reason;
  }
}

function slotKey(profile: string, slot: PinnedSlot): string {
  return `${profile}::${slot}`;
}

function getRecord(db: IDBDatabase, key: string): Promise<StoredPinRecord | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result as StoredPinRecord | undefined);
    req.onerror = () => reject(req.error);
  });
}

/** Record for a profile's slot; the Default profile also sees pre-profile records. */
async function findRecord(
  db: IDBDatabase,
  profile: string,
  slot: PinnedSlot,
): Promise<StoredPinRecord | undefined> {
  const rec = await getRecord(db, slotKey(profile, slot));
  if (rec || profile !== DEFAULT_PROFILE) return rec;
  return getRecord(db, slot);
}

function deleteKeys(db: IDBDatabase, keys: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    keys.forEach((k) => store.delete(k));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function savePinnedSlotOnce(
  slot: PinnedSlot,
  clip: ClipMetadata,
  profile: string,
): Promise<'handle' | 'file'> {
  const db = await openDb();
  try {
    const record: StoredPinRecord = {
      slot: slotKey(profile, slot),
      name: clip.name,
      fileHandle: clip.fileHandle,
      file: clip.fileHandle ? undefined : clip.file,
      savedAt: Date.now(),
    };

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save pinned clip'));
      tx.onabort = () =>
        reject(tx.error ?? new DOMException('Pinned clip save aborted', 'AbortError'));
    });
    if (profile === DEFAULT_PROFILE) {
      // Legacy-key cleanup is housekeeping; the pin itself is already saved.
      await deleteKeys(db, [slot]).catch(() => undefined);
    }
    return clip.fileHandle ? 'handle' : 'file';
  } finally {
    db.close();
  }
}

export async function savePinnedSlot(
  slot: PinnedSlot,
  clip: ClipMetadata,
  profile: string = DEFAULT_PROFILE,
): Promise<'handle' | 'file'> {
  if (!clip.fileHandle && clip.sizeBytes > MAX_FALLBACK_FILE_BYTES) {
    throw new PinSaveError(
      slot,
      new Error(
        'Without File System Access handles, only files under 180 MB can be pinned. Use the file picker button in Chrome/Edge to pin larger files.',
      ),
    );
  }

  // Best effort: ask the browser to keep our storage (pins, session) from
  // being evicted under pressure, and fail fast with a plain message when a
  // stored file copy clearly cannot fit (issue #20 was a silent Safari
  // quota/blocked failure). Handle-backed pins store almost nothing.
  try {
    await navigator.storage?.persist?.();
    if (!clip.fileHandle) {
      const { quota, usage } = (await navigator.storage?.estimate?.()) ?? {};
      const decision = storageQuotaDecision({
        estimatedBytes: clip.sizeBytes,
        quota,
        usage,
        target: 'browser-storage',
      });
      if (!decision.ok) {
        throw new DOMException('Pinned clip exceeds browser storage quota', 'QuotaExceededError');
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'QuotaExceededError') {
      throw new PinSaveError(slot, err);
    }
    // persist()/estimate() unsupported — the save itself will surface errors.
  }

  // One retry for transient failures (aborted/blocked transaction, another
  // tab briefly holding the database); quota/private failures won't heal.
  for (let attempt = 0; ; attempt++) {
    try {
      return await savePinnedSlotOnce(slot, clip, profile);
    } catch (err) {
      const classified = classifyPinSaveError(err, slot);
      if (attempt === 0 && classified.transient) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        continue;
      }
      throw new PinSaveError(slot, err);
    }
  }
}

export async function getPinnedSummary(
  profile: string = DEFAULT_PROFILE,
): Promise<{ intro: string | null; outro: string | null }> {
  try {
    const db = await openDb();
    const intro = (await findRecord(db, profile, 'intro'))?.name ?? null;
    const outro = (await findRecord(db, profile, 'outro'))?.name ?? null;
    db.close();
    return { intro, outro };
  } catch {
    return { intro: null, outro: null };
  }
}

export async function loadPinnedSlot(
  slot: PinnedSlot,
  profile: string = DEFAULT_PROFILE,
): Promise<{ file: File; fileHandle?: FileSystemFileHandle } | null> {
  const db = await openDb();
  const record = await findRecord(db, profile, slot);
  db.close();

  if (!record) return null;

  if (record.fileHandle) {
    const handle = record.fileHandle as FileSystemFileHandle & {
      queryPermission?: (desc: { mode: 'read' }) => Promise<PermissionState>;
      requestPermission?: (desc: { mode: 'read' }) => Promise<PermissionState>;
    };
    if (typeof handle.queryPermission === 'function') {
      let state = await handle.queryPermission({ mode: 'read' });
      if (state !== 'granted' && typeof handle.requestPermission === 'function') {
        state = await handle.requestPermission({ mode: 'read' });
      }
      if (state !== 'granted') {
        throw new Error(`Permission denied to read pinned ${slot} (${record.name}).`);
      }
    }
    const file = await record.fileHandle.getFile();
    return { file, fileHandle: record.fileHandle };
  }

  return record.file ? { file: record.file } : null;
}

export async function clearPinnedSlot(slot: PinnedSlot, profile: string = DEFAULT_PROFILE): Promise<void> {
  const db = await openDb();
  await deleteKeys(
    db,
    profile === DEFAULT_PROFILE ? [slotKey(profile, slot), slot] : [slotKey(profile, slot)],
  );
  db.close();
}

/** Remove both saved clips of a profile (used when the profile is deleted). */
export async function clearProfile(profile: string): Promise<void> {
  await clearPinnedSlot('intro', profile);
  await clearPinnedSlot('outro', profile);
}

// ---------- Last queue (restored on the next visit) ----------

const SESSION_KEY = '__queue_session__';

interface StoredSessionRecord {
  slot: typeof SESSION_KEY;
  session: SavedSession;
}

export async function saveQueueSession(session: SavedSession | null): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    if (session && session.entries.length) {
      store.put({ slot: SESSION_KEY, session } satisfies StoredSessionRecord);
    } else {
      store.delete(SESSION_KEY);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Failed to save the queue'));
  });
  db.close();
}

/**
 * Raw stored session (possibly old-shape, empty, completed or corrupt).
 * session.ts validates/migrates it and decides Resume vs fresh start, so
 * this deliberately does not filter by entry count.
 */
export async function loadQueueSession(): Promise<unknown> {
  try {
    const db = await openDb();
    const rec = (await getRecord(db, SESSION_KEY)) as unknown as StoredSessionRecord | undefined;
    db.close();
    return rec?.session ?? null;
  } catch {
    return null;
  }
}

/** Read access to a stored handle; asks the user when the browser requires it. */
export async function fileFromHandle(handle: FileSystemFileHandle): Promise<File | null> {
  const h = handle as FileSystemFileHandle & {
    queryPermission?: (desc: { mode: 'read' }) => Promise<PermissionState>;
    requestPermission?: (desc: { mode: 'read' }) => Promise<PermissionState>;
  };
  try {
    if (typeof h.queryPermission === 'function') {
      let state = await h.queryPermission({ mode: 'read' });
      if (state !== 'granted' && typeof h.requestPermission === 'function') {
        state = await h.requestPermission({ mode: 'read' });
      }
      if (state !== 'granted') return null;
    }
    return await handle.getFile();
  } catch {
    return null; // moved, deleted or permission refused
  }
}
