// Backup file location (spec §13.2): the auto-backup decision, the IndexedDB handle store, the
// permission helpers and the automatic backup against an in-memory database.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbClient } from '../../../db/client';
import { openImage } from '../../../db/restore';
import { loadSqlite, openMemoryDb } from '../../../db/testing/memoryDb';
import { createAccount } from '../../../services/accounts';
import { backupStatus } from '../../../services/backup';
import type { ServiceEnv } from '../../../services/core';
import {
  AUTO_BACKUP_MIN_INTERVAL_MS,
  autoBackup,
  backupNow,
  createHandleStore,
  parseReminderDays,
  queryWritePermission,
  requestWritePermission,
  shouldAutoBackup,
  supportsFileSystemAccess,
  writeToHandle,
  type BackupFileHandle,
  type HandleStore,
  type PermissionStateLike,
} from './backupTarget';

// ---------------------------------------------------------------- fakes

/** Just enough of IndexedDB for createHandleStore: open + one object store with get/put/delete. */
function fakeIndexedDb(): { factory: IDBFactory; data: Map<string, Map<IDBValidKey, unknown>>; upgrades: number } {
  const data = new Map<string, Map<IDBValidKey, unknown>>();
  const state = { factory: null as unknown as IDBFactory, data, upgrades: 0 };
  const req = <T,>(run: () => T) => {
    const r: { result?: T; error: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null } = { error: null, onsuccess: null, onerror: null };
    setTimeout(() => {
      try {
        r.result = run();
        r.onsuccess?.();
      } catch (e) {
        r.error = e;
        r.onerror?.();
      }
    }, 0);
    return r;
  };
  const db = {
    objectStoreNames: { contains: (n: string) => data.has(n) },
    createObjectStore: (n: string) => data.set(n, new Map()),
    transaction: (name: string) => ({
      objectStore: () => {
        const store = data.get(name);
        if (!store) throw new Error(`no store ${name}`);
        return {
          get: (k: IDBValidKey) => req(() => store.get(k)),
          put: (v: unknown, k: IDBValidKey) => req(() => void store.set(k, v)),
          delete: (k: IDBValidKey) => req(() => void store.delete(k)),
        };
      },
    }),
    close: () => undefined,
  };
  state.factory = {
    open: () => {
      const r: { result: typeof db; onupgradeneeded: (() => void) | null; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
        result: db,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      setTimeout(() => {
        if (data.size === 0) {
          state.upgrades++;
          r.onupgradeneeded?.();
        }
        r.onsuccess?.();
      }, 0);
      return r;
    },
  } as unknown as IDBFactory;
  return state;
}

function fakeHandle(opts: { permission?: PermissionStateLike; afterRequest?: PermissionStateLike; failWrite?: boolean; name?: string } = {}) {
  const written: Uint8Array[] = [];
  let permission = opts.permission ?? 'granted';
  let closed = 0;
  const handle: BackupFileHandle = {
    kind: 'file',
    name: opts.name ?? 'backup.sqlite',
    createWritable: async () => ({
      write: async (d) => {
        if (opts.failWrite) throw new Error('disk full');
        written.push(d as Uint8Array);
      },
      close: async () => {
        closed++;
      },
    }),
    queryPermission: async () => permission,
    requestPermission: async () => {
      permission = opts.afterRequest ?? permission;
      return permission;
    },
  };
  return { handle, written, closes: () => closed };
}

const memoryStore = (h: BackupFileHandle | null): HandleStore => {
  let current = h;
  return {
    get: async () => current,
    set: async (x) => {
      current = x;
    },
    clear: async () => {
      current = null;
    },
  };
};

// ---------------------------------------------------------------- pure decision

describe('shouldAutoBackup', () => {
  const base = { supported: true, hasHandle: true, permission: 'granted' as const, changesSinceBackup: true, running: false, lastAttemptAt: null, now: 1_000_000 };

  it('writes when a granted file exists and data changed', () => {
    expect(shouldAutoBackup(base)).toBe(true);
  });

  it('never prompts: anything but granted skips', () => {
    expect(shouldAutoBackup({ ...base, permission: 'prompt' })).toBe(false);
    expect(shouldAutoBackup({ ...base, permission: 'denied' })).toBe(false);
    expect(shouldAutoBackup({ ...base, permission: null })).toBe(false);
  });

  it('skips without the API, without a file, without changes, or while running', () => {
    expect(shouldAutoBackup({ ...base, supported: false })).toBe(false);
    expect(shouldAutoBackup({ ...base, hasHandle: false })).toBe(false);
    expect(shouldAutoBackup({ ...base, changesSinceBackup: false })).toBe(false);
    expect(shouldAutoBackup({ ...base, running: true })).toBe(false);
  });

  it('waits a minute between attempts', () => {
    expect(shouldAutoBackup({ ...base, lastAttemptAt: base.now - AUTO_BACKUP_MIN_INTERVAL_MS + 1 })).toBe(false);
    expect(shouldAutoBackup({ ...base, lastAttemptAt: base.now - AUTO_BACKUP_MIN_INTERVAL_MS })).toBe(true);
  });
});

describe('parseReminderDays', () => {
  it('accepts whole numbers 1–365 only', () => {
    expect(parseReminderDays('7')).toBe(7);
    expect(parseReminderDays(' 30 ')).toBe(30);
    expect(parseReminderDays('365')).toBe(365);
    for (const bad of ['', '0', '366', '2.5', '-3', 'abc', '1e2']) expect(parseReminderDays(bad)).toBeNull();
  });
});

// ---------------------------------------------------------------- handle store

describe('createHandleStore', () => {
  it('keeps, returns and clears the handle; creates the store once', async () => {
    const fake = fakeIndexedDb();
    const store = createHandleStore(fake.factory);
    expect(await store.get()).toBeNull();
    const { handle } = fakeHandle({ name: 'mine.sqlite' });
    await store.set(handle);
    expect((await store.get())?.name).toBe('mine.sqlite');
    // A second store over the same database sees it (no second upgrade).
    expect((await createHandleStore(fake.factory).get())?.name).toBe('mine.sqlite');
    expect(fake.upgrades).toBe(1);
    await store.clear();
    expect(await store.get()).toBeNull();
  });

  it('ignores a stored value that is not a file handle', async () => {
    const fake = fakeIndexedDb();
    const store = createHandleStore(fake.factory);
    await store.set({ kind: 'file', name: 'x' } as unknown as BackupFileHandle);
    expect(await store.get()).toBeNull();
  });

  it('without IndexedDB: nothing stored, get gives null', async () => {
    const store = createHandleStore(undefined);
    expect(await store.get()).toBeNull();
    await expect(store.set(fakeHandle().handle)).rejects.toThrow();
  });
});

// ---------------------------------------------------------------- permission and writing

describe('permission helpers', () => {
  it('query never asks; request asks only when not yet granted', async () => {
    const prompt = fakeHandle({ permission: 'prompt', afterRequest: 'granted' });
    expect(await queryWritePermission(prompt.handle)).toBe('prompt');
    expect(await requestWritePermission(prompt.handle)).toBe('granted');
    const bare: BackupFileHandle = { kind: 'file', name: 'x', createWritable: prompt.handle.createWritable };
    expect(await queryWritePermission(bare)).toBe('prompt');
    expect(await requestWritePermission(bare)).toBe('prompt');
  });

  it('writeToHandle writes the bytes and always closes', async () => {
    const ok = fakeHandle();
    await writeToHandle(ok.handle, new Uint8Array([1, 2, 3]));
    expect(ok.written).toHaveLength(1);
    expect(ok.closes()).toBe(1);
    const bad = fakeHandle({ failWrite: true });
    await expect(writeToHandle(bad.handle, new Uint8Array([1]))).rejects.toThrow('disk full');
    expect(bad.closes()).toBe(1);
  });
});

// ---------------------------------------------------------------- automatic backup with a database

describe('autoBackup / backupNow (in-memory database)', () => {
  let db: DbClient;
  let env: ServiceEnv;
  let clock: Date;

  beforeEach(async () => {
    clock = new Date('2026-12-06T08:00:00Z');
    db = await openMemoryDb({ clock: () => clock });
    env = { db, clock: () => clock };
    vi.stubGlobal('showSaveFilePicker', () => Promise.reject(new Error('not in tests')));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('detects the File System Access API', () => {
    expect(supportsFileSystemAccess()).toBe(true);
    expect(supportsFileSystemAccess({})).toBe(false);
  });

  it('writes a .sqlite backup into the granted file after changes, then not again', async () => {
    await createAccount(env, { name: 'Main' });
    expect((await backupStatus(env)).changesSinceBackup).toBe(true);
    const f = fakeHandle();
    expect(await autoBackup(env, { running: false, lastAttemptAt: null }, memoryStore(f.handle))).toBe(true);
    expect(f.written).toHaveLength(1);
    expect(new TextDecoder().decode(f.written[0]!.subarray(0, 15))).toBe('SQLite format 3');
    const status = await backupStatus(env);
    expect(status.lastAt).toBe(clock.toISOString());
    expect(status.changesSinceBackup).toBe(false);
    // Nothing changed since: no second write.
    expect(await autoBackup(env, { running: false, lastAttemptAt: null }, memoryStore(f.handle))).toBe(false);
    expect(f.written).toHaveLength(1);
  });

  it('does not write (or prompt) when permission is not granted, nor without a file or changes', async () => {
    const prompt = fakeHandle({ permission: 'prompt', afterRequest: 'granted' });
    await createAccount(env, { name: 'Main' });
    expect(await autoBackup(env, { running: false, lastAttemptAt: null }, memoryStore(prompt.handle))).toBe(false);
    expect(prompt.written).toHaveLength(0);
    expect(await queryWritePermission(prompt.handle)).toBe('prompt');
    expect(await autoBackup(env, { running: false, lastAttemptAt: null }, memoryStore(null))).toBe(false);
  });

  it('a failed file write leaves backup.lastAt unchanged (never marked)', async () => {
    await createAccount(env, { name: 'Main' });
    const bad = fakeHandle({ failWrite: true });
    await expect(autoBackup(env, { running: false, lastAttemptAt: null }, memoryStore(bad.handle))).rejects.toThrow('disk full');
    const status = await backupStatus(env);
    expect(status.lastAt).toBeNull();
    expect(status.changesSinceBackup).toBe(true);
    // An earlier successful backup time stays as it was.
    await autoBackup(env, { running: false, lastAttemptAt: null }, memoryStore(fakeHandle().handle));
    const first = (await backupStatus(env)).lastAt;
    clock = new Date('2026-12-07T08:00:00Z');
    await createAccount(env, { name: 'Second' });
    await expect(autoBackup(env, { running: false, lastAttemptAt: null }, memoryStore(bad.handle))).rejects.toThrow('disk full');
    expect((await backupStatus(env)).lastAt).toBe(first);
  });

  it('a failed clean export leaves backup.lastAt unchanged', async () => {
    await createAccount(env, { name: 'Main' });
    const failing: ServiceEnv = { ...env, db: { ...db, exportClean: () => Promise.reject(new Error('export failed')) } };
    const f = fakeHandle();
    await expect(autoBackup(failing, { running: false, lastAttemptAt: null }, memoryStore(f.handle))).rejects.toThrow('export failed');
    expect(f.written).toHaveLength(0);
    expect((await backupStatus(env)).lastAt).toBeNull();
  });

  it('aborts the writable on a failed write when the browser can', async () => {
    let aborted = 0;
    let closed = 0;
    const handle: BackupFileHandle = {
      kind: 'file',
      name: 'x.sqlite',
      createWritable: async () => ({
        write: async () => {
          throw new Error('disk full');
        },
        close: async () => {
          closed++;
        },
        abort: async () => {
          aborted++;
        },
      }),
    };
    await expect(writeToHandle(handle, new Uint8Array([1]))).rejects.toThrow('disk full');
    expect({ aborted, closed }).toEqual({ aborted: 1, closed: 0 });
  });

  it('the backup file itself records its backup.lastAt', async () => {
    await createAccount(env, { name: 'Main' });
    const f = fakeHandle();
    await autoBackup(env, { running: false, lastAttemptAt: null }, memoryStore(f.handle));
    const sqlite3 = await loadSqlite();
    const copy = openImage(sqlite3, f.written[0]!);
    try {
      expect(copy.selectValue("SELECT value FROM settings WHERE key = 'backup.lastAt'")).toBe(JSON.stringify(clock.toISOString()));
    } finally {
      copy.close();
    }
  });

  it('backupNow writes into the chosen file, asking for permission on the click', async () => {
    await createAccount(env, { name: 'Main' });
    const f = fakeHandle({ permission: 'prompt', afterRequest: 'granted', name: 'my-backup.sqlite' });
    const r = await backupNow(env, { json: false, store: memoryStore(f.handle) });
    expect(r).toMatchObject({ sqlite: 'file', fileName: 'my-backup.sqlite', jsonFileName: null });
    expect(f.written).toHaveLength(1);
    expect((await backupStatus(env)).changesSinceBackup).toBe(false);
  });

  it('the token never reaches the backup file', async () => {
    const token = 'github_pat_AUTO_secret_42';
    await db.exec(`INSERT INTO settings (key, value, updated_at) VALUES ('github.token', ?, 'x')`, [JSON.stringify(token)]);
    await createAccount(env, { name: 'Main' });
    const f = fakeHandle();
    await autoBackup(env, { running: false, lastAttemptAt: null }, memoryStore(f.handle));
    const text = new TextDecoder('latin1').decode(f.written[0]!);
    expect(text.includes(token)).toBe(false);
  });
});
