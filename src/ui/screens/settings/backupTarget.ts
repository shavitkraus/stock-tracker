// Where "Back up now" writes (spec §13.1–13.2). With the File System Access API (Chrome on desktop
// and Android) the owner picks a backup file once; its handle is kept in IndexedDB (the settings
// table cannot hold it) and the app overwrites that file with a fresh backup: on request, and
// automatically when the page is hidden after a session with changes — only if permission is
// still granted, never prompting then. Elsewhere every backup is a normal download.
import type { QueryKey } from '@tanstack/react-query';
import { backupJson, backupSqlite, backupStatus, markBackedUp } from '../../../services/backup';
import type { ServiceEnv } from '../../../services/core';
import { downloadFile, MIME } from '../data/database/files';

/** Query key of backupStatus, shared by Settings and the reminder banner. */
export const BACKUP_STATUS_KEY: QueryKey = ['backup', 'status'];
/** Query key of the chosen backup file (name and permission). */
export const BACKUP_TARGET_KEY: QueryKey = ['backup', 'target'];

// ---------------------------------------------------------------- File System Access (minimal types)

export type PermissionStateLike = 'granted' | 'denied' | 'prompt';

interface WritableLike {
  write(data: BlobPart): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
}

/** The parts of FileSystemFileHandle used here (permission methods are not in lib.dom yet). */
export interface BackupFileHandle {
  readonly kind: 'file';
  readonly name: string;
  createWritable(): Promise<WritableLike>;
  queryPermission?(desc: { mode: 'readwrite' }): Promise<PermissionStateLike>;
  requestPermission?(desc: { mode: 'readwrite' }): Promise<PermissionStateLike>;
}

interface SavePickerWindow {
  showSaveFilePicker?: (opts: {
    suggestedName?: string;
    id?: string;
    types?: { description?: string; accept: Record<string, string[]> }[];
  }) => Promise<BackupFileHandle>;
}

export function supportsFileSystemAccess(win: unknown = globalThis): boolean {
  return typeof (win as SavePickerWindow | undefined)?.showSaveFilePicker === 'function';
}

// ---------------------------------------------------------------- handle store (IndexedDB)

const IDB_NAME = 'stock-tracker-ui';
const IDB_STORE = 'handles';
const HANDLE_KEY = 'backupFile';

export interface HandleStore {
  get(): Promise<BackupFileHandle | null>;
  set(handle: BackupFileHandle): Promise<void>;
  clear(): Promise<void>;
}

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Keeps the one backup file handle in its own small IndexedDB database. */
export function createHandleStore(factory: IDBFactory | undefined): HandleStore {
  async function withStore<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    if (!factory) throw new Error('IndexedDB is not available');
    const open = factory.open(IDB_NAME, 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(IDB_STORE)) open.result.createObjectStore(IDB_STORE);
    };
    const db = await request(open);
    try {
      return await request(fn(db.transaction(IDB_STORE, mode).objectStore(IDB_STORE)));
    } finally {
      db.close();
    }
  }
  return {
    async get() {
      if (!factory) return null;
      const v = (await withStore('readonly', (s) => s.get(HANDLE_KEY))) as BackupFileHandle | undefined;
      return v && typeof v === 'object' && typeof v.createWritable === 'function' ? v : null;
    },
    async set(handle) {
      await withStore('readwrite', (s) => s.put(handle, HANDLE_KEY));
    },
    async clear() {
      if (!factory) return;
      await withStore('readwrite', (s) => s.delete(HANDLE_KEY));
    },
  };
}

let defaultStore: HandleStore | null = null;
export function handleStore(): HandleStore {
  defaultStore ??= createHandleStore(typeof indexedDB === 'undefined' ? undefined : indexedDB);
  return defaultStore;
}

// ---------------------------------------------------------------- permission and writing

/** Current permission without prompting ('prompt' when the browser does not say). */
export async function queryWritePermission(handle: BackupFileHandle): Promise<PermissionStateLike> {
  try {
    return (await handle.queryPermission?.({ mode: 'readwrite' })) ?? 'prompt';
  } catch {
    return 'prompt';
  }
}

/** Asks for permission; call only from a click (user activation). */
export async function requestWritePermission(handle: BackupFileHandle): Promise<PermissionStateLike> {
  const now = await queryWritePermission(handle);
  if (now === 'granted' || !handle.requestPermission) return now;
  try {
    return await handle.requestPermission({ mode: 'readwrite' });
  } catch {
    return 'denied';
  }
}

/**
 * Writes the bytes and closes (closing is what replaces the file). On a failed write the stream is
 * aborted when the browser supports it, so the previous file stays as it was; resolves only after
 * close() resolved.
 */
export async function writeToHandle(handle: BackupFileHandle, bytes: Uint8Array): Promise<void> {
  const w = await handle.createWritable();
  try {
    await w.write(bytes as BlobPart);
  } catch (err) {
    if (w.abort) await w.abort().catch(() => undefined);
    else await w.close().catch(() => undefined);
    throw err;
  }
  await w.close();
}

/** Asks the owner where to keep the backup file (once) and remembers it. Null when cancelled. */
export async function chooseBackupLocation(store: HandleStore = handleStore()): Promise<BackupFileHandle | null> {
  const picker = (globalThis as SavePickerWindow).showSaveFilePicker;
  if (!picker) return null;
  let handle: BackupFileHandle;
  try {
    handle = await picker({
      suggestedName: 'stock-tracker-backup.sqlite',
      id: 'stock-tracker-backup',
      types: [{ description: 'SQLite database', accept: { 'application/vnd.sqlite3': ['.sqlite'] } }],
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    throw err;
  }
  await store.set(handle);
  return handle;
}

export interface BackupTargetInfo {
  supported: boolean;
  /** Name of the chosen file, null when none. */
  fileName: string | null;
  permission: PermissionStateLike | null;
}

export async function backupTargetInfo(store: HandleStore = handleStore()): Promise<BackupTargetInfo> {
  const supported = supportsFileSystemAccess();
  if (!supported) return { supported, fileName: null, permission: null };
  const handle = await store.get().catch(() => null);
  return { supported, fileName: handle?.name ?? null, permission: handle ? await queryWritePermission(handle) : null };
}

// ---------------------------------------------------------------- the decision and the actions

/** Reminder days typed in Settings: a whole number 1–365, else null. */
export function parseReminderDays(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n >= 1 && n <= 365 ? n : null;
}

export interface AutoBackupInput {
  supported: boolean;
  hasHandle: boolean;
  permission: PermissionStateLike | null;
  changesSinceBackup: boolean;
  running: boolean;
  /** ms epoch of the last automatic attempt, or null. */
  lastAttemptAt: number | null;
  now: number;
}

/** Minimum time between two automatic attempts (visibility can flip quickly). */
export const AUTO_BACKUP_MIN_INTERVAL_MS = 60_000;

/**
 * Write a fresh backup now, without asking? Only with a chosen file whose permission is already
 * granted, when something changed since the last backup, and not twice within a minute.
 */
export function shouldAutoBackup(i: AutoBackupInput): boolean {
  if (!i.supported || !i.hasHandle || i.permission !== 'granted') return false;
  if (!i.changesSinceBackup || i.running) return false;
  return i.lastAttemptAt === null || i.now - i.lastAttemptAt >= AUTO_BACKUP_MIN_INTERVAL_MS;
}

/**
 * The `.sqlite` backup written into the chosen file. The copy records backup.lastAt itself; the
 * live database is marked only after the file was written and closed, so a failure at any step
 * leaves the reminder as it was.
 */
async function backupIntoHandle(env: ServiceEnv, handle: BackupFileHandle): Promise<string> {
  const backup = await backupSqlite(env);
  await writeToHandle(handle, backup.bytes);
  return markBackedUp(env, backup.at);
}

export interface BackupNowResult {
  /** 'file': written into the chosen file; 'download': saved by the browser as a download. */
  sqlite: 'file' | 'download';
  fileName: string;
  jsonFileName: string | null;
  at: string;
}

/**
 * "Back up now" (a click): into the chosen file when there is one and permission is (or now
 * becomes) granted, else a download; optionally also the JSON backup as a download.
 */
export async function backupNow(env: ServiceEnv, opts: { json: boolean; store?: HandleStore }): Promise<BackupNowResult> {
  const store = opts.store ?? handleStore();
  const handle = supportsFileSystemAccess() ? await store.get().catch(() => null) : null;
  let result: BackupNowResult;
  if (handle && (await requestWritePermission(handle)) === 'granted') {
    const at = await backupIntoHandle(env, handle);
    result = { sqlite: 'file', fileName: handle.name, jsonFileName: null, at };
  } else {
    const b = await backupSqlite(env);
    downloadFile(b.fileName, b.bytes, MIME.sqlite);
    // Handed to the browser's download: the furthest the page can follow it.
    await markBackedUp(env, b.at);
    result = { sqlite: 'download', fileName: b.fileName, jsonFileName: null, at: b.at };
  }
  if (opts.json) {
    const j = await backupJson(env);
    downloadFile(j.fileName, j.text, MIME.json);
    await markBackedUp(env, j.at);
    result = { ...result, jsonFileName: j.fileName, at: j.at };
  }
  return result;
}

/**
 * The automatic backup after a session with changes (page hidden). Never prompts; returns true
 * when a backup was written.
 */
export async function autoBackup(
  env: ServiceEnv,
  state: { running: boolean; lastAttemptAt: number | null },
  store: HandleStore = handleStore(),
): Promise<boolean> {
  const supported = supportsFileSystemAccess();
  if (!supported) return false;
  const handle = await store.get().catch(() => null);
  if (!handle) return false;
  const permission = await queryWritePermission(handle);
  const { changesSinceBackup } = await backupStatus(env);
  if (!shouldAutoBackup({ supported, hasHandle: true, permission, changesSinceBackup, running: state.running, lastAttemptAt: state.lastAttemptAt, now: Date.now() })) {
    return false;
  }
  await backupIntoHandle(env, handle);
  return true;
}
