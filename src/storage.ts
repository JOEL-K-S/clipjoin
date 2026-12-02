import type { ClipMetadata } from './types';

export type PinnedSlot = 'intro' | 'outro';

interface StoredPinRecord {
  slot: PinnedSlot;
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
  });
}

export async function savePinnedSlot(slot: PinnedSlot, clip: ClipMetadata): Promise<'handle' | 'file'> {
  if (!clip.fileHandle && clip.sizeBytes > MAX_FALLBACK_FILE_BYTES) {
    throw new Error(
      'Without File System Access handles, only files under 180 MB can be pinned. Use the file picker button in Chrome/Edge to pin larger files.',
    );
  }

  const db = await openDb();
  const record: StoredPinRecord = {
    slot,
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
  });
  db.close();

  return clip.fileHandle ? 'handle' : 'file';
}

export async function getPinnedSummary(): Promise<{ intro: string | null; outro: string | null }> {
  try {
    const db = await openDb();
    const records = await new Promise<StoredPinRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as StoredPinRecord[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();

    const intro = records.find((r) => r.slot === 'intro')?.name ?? null;
    const outro = records.find((r) => r.slot === 'outro')?.name ?? null;
    return { intro, outro };
  } catch {
    return { intro: null, outro: null };
  }
}

export async function loadPinnedSlot(
  slot: PinnedSlot,
): Promise<{ file: File; fileHandle?: FileSystemFileHandle } | null> {
  const db = await openDb();
  const record = await new Promise<StoredPinRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(slot);
    req.onsuccess = () => resolve(req.result as StoredPinRecord | undefined);
    req.onerror = () => reject(req.error);
  });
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

export async function clearPinnedSlot(slot: PinnedSlot): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(slot);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
