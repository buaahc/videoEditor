import type { ProjectFileHandle } from './projectFile.ts';

const DB_NAME = 'voiceblur-local-handles';
const DB_VERSION = 1;
const STORE_MEDIA_HANDLES = 'media-handles';
const PROJECT_PATHS_STORAGE_KEY = 'voiceblur:project-paths:v1';

export interface MediaHandleIdentity {
  fileName: string;
  fileSize?: number;
}

export interface RememberedMediaEntry {
  key: string;
  fileName: string;
  fileSize: number;
  savedAt: string;
  handle: ProjectFileHandle;
}

/**
 * Generates deterministic lookup keys for a local media file handle.
 * Prefers exact `fileName::fileSize`, falling back to `fileName` when size is unavailable.
 */
export function buildMediaHandleKeys(identity: MediaHandleIdentity): string[] {
  const cleanName = (identity.fileName || '').trim().toLowerCase();
  if (!cleanName) return [];
  const size =
    typeof identity.fileSize === 'number' && Number.isFinite(identity.fileSize) && identity.fileSize > 0
      ? Math.round(identity.fileSize)
      : 0;
  if (size > 0) {
    return [`${cleanName}::${size}`, cleanName];
  }
  return [cleanName];
}

function openHandleDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_MEDIA_HANDLES)) {
          db.createObjectStore(STORE_MEDIA_HANDLES, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbPut(db: IDBDatabase, entry: RememberedMediaEntry): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_MEDIA_HANDLES, 'readwrite');
      tx.objectStore(STORE_MEDIA_HANDLES).put(entry);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

function idbGet(db: IDBDatabase, key: string): Promise<RememberedMediaEntry | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_MEDIA_HANDLES, 'readonly');
      const req = tx.objectStore(STORE_MEDIA_HANDLES).get(key);
      req.onsuccess = () => {
        const value = req.result as RememberedMediaEntry | undefined;
        resolve(value && value.handle ? value : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbDelete(db: IDBDatabase, key: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_MEDIA_HANDLES, 'readwrite');
      tx.objectStore(STORE_MEDIA_HANDLES).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Persists a source media FileSystemFileHandle in browser IndexedDB so future project
 * imports on the same browser can re-link the local file without manual drag-and-drop.
 */
export async function saveRememberedMediaHandle(
  identity: MediaHandleIdentity,
  handle: ProjectFileHandle,
): Promise<boolean> {
  const keys = buildMediaHandleKeys(identity);
  if (keys.length === 0 || typeof handle.getFile !== 'function') return false;
  const db = await openHandleDb();
  if (!db) return false;
  const fileSize =
    typeof identity.fileSize === 'number' && Number.isFinite(identity.fileSize) && identity.fileSize > 0
      ? Math.round(identity.fileSize)
      : 0;
  const now = new Date().toISOString();
  try {
    const results = await Promise.all(
      keys.map((key) =>
        idbPut(db, {
          key,
          fileName: identity.fileName,
          fileSize,
          savedAt: now,
          handle,
        }),
      ),
    );
    return results.some(Boolean);
  } finally {
    db.close();
  }
}

export async function findRememberedMediaHandle(
  identity: MediaHandleIdentity,
): Promise<RememberedMediaEntry | null> {
  const keys = buildMediaHandleKeys(identity);
  if (keys.length === 0) return null;
  const db = await openHandleDb();
  if (!db) return null;
  try {
    for (const key of keys) {
      const found = await idbGet(db, key);
      if (found) return found;
    }
    return null;
  } finally {
    db.close();
  }
}

export async function removeRememberedMediaHandle(
  identity: MediaHandleIdentity,
): Promise<void> {
  const keys = buildMediaHandleKeys(identity);
  if (keys.length === 0) return;
  const db = await openHandleDb();
  if (!db) return;
  try {
    await Promise.all(keys.map((key) => idbDelete(db, key)));
  } finally {
    db.close();
  }
}

/**
 * Checks read permission on a remembered handle without prompting when `requestIfNeeded` is false.
 */
export async function checkOrRequestMediaReadPermission(
  handle: ProjectFileHandle,
  requestIfNeeded: boolean,
): Promise<'granted' | 'prompt' | 'denied'> {
  if (typeof handle.queryPermission === 'function') {
    const state = await handle.queryPermission({ mode: 'read' });
    if (state === 'granted') return 'granted';
    if (!requestIfNeeded) return state;
  } else {
    return 'granted';
  }
  if (requestIfNeeded && typeof handle.requestPermission === 'function') {
    const requested = await handle.requestPermission({ mode: 'read' });
    return requested;
  }
  return 'prompt';
}

export function normalizeProjectPathKey(projectFileName: string): string {
  return (projectFileName || '').trim().toLowerCase().replace(/\.vbproj$/i, '');
}

export function loadProjectPathMemo(projectFileName: string | null | undefined): string {
  if (!projectFileName || typeof localStorage === 'undefined') return '';
  const key = normalizeProjectPathKey(projectFileName);
  if (!key) return '';
  try {
    const raw = localStorage.getItem(PROJECT_PATHS_STORAGE_KEY);
    if (!raw) return '';
    const map = JSON.parse(raw) as Record<string, string>;
    return typeof map?.[key] === 'string' ? map[key].trim() : '';
  } catch {
    return '';
  }
}

export function saveProjectPathMemo(
  projectFileName: string | null | undefined,
  fullPath: string,
): void {
  if (!projectFileName || typeof localStorage === 'undefined') return;
  const key = normalizeProjectPathKey(projectFileName);
  if (!key) return;
  try {
    const raw = localStorage.getItem(PROJECT_PATHS_STORAGE_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    const cleaned = fullPath.trim();
    if (cleaned) {
      map[key] = cleaned;
    } else {
      delete map[key];
    }
    localStorage.setItem(PROJECT_PATHS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private mode failures
  }
}

/**
 * Formats the save success notice honestly showing either the user-recorded full path
 * or the saved filename with a concise note when browsers hide parent directories.
 */
export function formatProjectSavedNotice(params: {
  fileName: string;
  recordedPath?: string | null;
  saveAs?: boolean;
  overwrittenInPlace?: boolean;
  viaFallbackDownload?: boolean;
}): string {
  const cleanPath = (params.recordedPath || '').trim();
  const action = params.saveAs ? '已另存工程文件' : '已保存工程文件';
  if (cleanPath) {
    return `${action}「${cleanPath}」`;
  }
  if (params.viaFallbackDownload) {
    return `${action}「${params.fileName}」（请在浏览器下载记录中查看保存目录）`;
  }
  if (params.overwrittenInPlace) {
    return `${action}「${params.fileName}」（已直接覆写原文件；浏览器隐藏上层目录，点击右上角工程名可备注完整路径）`;
  }
  return `${action}「${params.fileName}」（浏览器隐藏上层目录，点击右上角工程名可备注完整路径）`;
}
