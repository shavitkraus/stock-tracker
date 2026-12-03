/// <reference lib="webworker" />
import sqlite3InitModule, { type OpfsSAHPoolDatabase, type SAHPoolUtil } from '@sqlite.org/sqlite-wasm';
import { execOn, execScript } from './executor';
import { migrate, needsUpgrade } from './migrate';
import {
  DB_DIRECTORY,
  DB_FILE_NAME,
  DB_VFS_NAME,
  type DbInfo,
  type DbRequest,
  type DbResponse,
} from './protocol';

declare const self: DedicatedWorkerGlobalScope;

const SNAPSHOT_PREFIX = '/snapshots/';
const SNAPSHOTS_KEPT = 5;

let pool: SAHPoolUtil | undefined;
let db: OpfsSAHPoolDatabase | undefined;
let sqliteVersion = '';

/** Copies the database file inside OPFS and keeps only the newest snapshots (spec §13.5). */
async function snapshot(reason: string): Promise<void> {
  if (!pool) return;
  const bytes = pool.exportFile(DB_FILE_NAME);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await pool.importDb(`${SNAPSHOT_PREFIX}${stamp}_${reason}.sqlite`, bytes);
  const snapshots = pool
    .getFileNames()
    .filter((name) => name.startsWith(SNAPSHOT_PREFIX))
    .sort();
  for (const old of snapshots.slice(0, Math.max(0, snapshots.length - SNAPSHOTS_KEPT))) pool.unlink(old);
}

async function open(): Promise<DbInfo> {
  if (!db) {
    const sqlite3 = await sqlite3InitModule();
    sqliteVersion = sqlite3.version.libVersion;
    // opfs-sahpool needs no COOP/COEP headers (GitHub Pages cannot send them).
    pool = await sqlite3.installOpfsSAHPoolVfs({ name: DB_VFS_NAME, directory: DB_DIRECTORY, initialCapacity: 16 });
    await pool.reserveMinimumCapacity(16);
    db = new pool.OpfsSAHPoolDb(DB_FILE_NAME);
    const conn = db;
    conn.exec('PRAGMA foreign_keys = ON');
    const target = {
      userVersion: () => Number(execOn(conn, 'PRAGMA user_version')[0]?.user_version ?? 0),
      script: (sql: string) => execScript(conn, sql),
    };
    if (needsUpgrade(target.userVersion())) await snapshot('pre-migration');
    migrate(target);
  }
  return info();
}

function requireDb(): OpfsSAHPoolDatabase {
  if (!db) throw new Error('Database is not open');
  return db;
}

function info(): DbInfo {
  const conn = requireDb();
  return {
    engine: 'sqlite-wasm/opfs-sahpool',
    sqliteVersion,
    fileName: DB_FILE_NAME,
    fileSizeBytes: pool ? pool.exportFile(DB_FILE_NAME).byteLength : 0,
    userVersion: Number(execOn(conn, 'PRAGMA user_version')[0]?.user_version ?? 0),
  };
}

function close(): void {
  db?.close();
  db = undefined;
  // Releases the OPFS access handles so another tab can take the database over.
  pool?.pauseVfs();
}

async function handle(req: DbRequest): Promise<unknown> {
  switch (req.op) {
    case 'open':
      return open();
    case 'exec':
      return execOn(requireDb(), req.sql, req.params);
    case 'info':
      return info();
    case 'export':
      requireDb();
      return pool!.exportFile(DB_FILE_NAME);
    case 'close':
      close();
      return null;
  }
}

self.onmessage = (event: MessageEvent<DbRequest>) => {
  const req = event.data;
  handle(req).then(
    (result) => self.postMessage({ id: req.id, ok: true, result } satisfies DbResponse),
    (err: unknown) =>
      self.postMessage({
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      } satisfies DbResponse),
  );
};
