/// <reference lib="webworker" />
import sqlite3InitModule, { type OpfsSAHPoolDatabase, type SAHPoolUtil } from '@sqlite.org/sqlite-wasm';
import {
  DB_DIRECTORY,
  DB_FILE_NAME,
  DB_VFS_NAME,
  type DbInfo,
  type DbRequest,
  type DbResponse,
  type Row,
  type SqlValue,
} from './protocol';

declare const self: DedicatedWorkerGlobalScope;

let pool: SAHPoolUtil | undefined;
let db: OpfsSAHPoolDatabase | undefined;
let sqliteVersion = '';

async function open(): Promise<DbInfo> {
  if (!db) {
    const sqlite3 = await sqlite3InitModule();
    sqliteVersion = sqlite3.version.libVersion;
    // opfs-sahpool needs no COOP/COEP headers (GitHub Pages cannot send them).
    pool = await sqlite3.installOpfsSAHPoolVfs({
      name: DB_VFS_NAME,
      directory: DB_DIRECTORY,
      initialCapacity: 12,
    });
    db = new pool.OpfsSAHPoolDb(DB_FILE_NAME);
    db.exec('PRAGMA foreign_keys = ON');
    // M0 spike only: the real schema arrives with the M1 migrations.
    db.exec(
      'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)',
    );
  }
  return info();
}

function requireDb(): OpfsSAHPoolDatabase {
  if (!db) throw new Error('Database is not open');
  return db;
}

function exec(sql: string, params?: SqlValue[]): Row[] {
  return requireDb().exec({
    sql,
    bind: params && params.length > 0 ? params : undefined,
    rowMode: 'object',
    returnValue: 'resultRows',
  }) as Row[];
}

function info(): DbInfo {
  const userVersion = Number(exec('PRAGMA user_version')[0]?.user_version ?? 0);
  const fileSizeBytes = pool ? pool.exportFile(DB_FILE_NAME).byteLength : 0;
  return {
    engine: 'sqlite-wasm/opfs-sahpool',
    sqliteVersion,
    fileName: DB_FILE_NAME,
    fileSizeBytes,
    userVersion,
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
      return exec(req.sql, req.params);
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
