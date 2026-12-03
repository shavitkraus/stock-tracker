// In-memory SQLite for unit tests (Node). Same schema and client semantics as the browser database.
import sqlite3InitModule, { type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { createDbClient, type DbClient } from '../client';
import { execOn, execScript } from '../executor';
import { migrate } from '../migrate';

let modulePromise: Promise<Sqlite3Static> | undefined;

export async function openMemoryDb(): Promise<DbClient> {
  modulePromise ??= sqlite3InitModule();
  const sqlite3 = await modulePromise;
  const db = new sqlite3.oo1.DB(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate({
    userVersion: () => Number(execOn(db, 'PRAGMA user_version')[0]?.user_version ?? 0),
    script: (sql) => execScript(db, sql),
  });
  return createDbClient({
    exec: async (sql, params) => execOn(db, sql, params),
    info: async () => ({
      engine: 'sqlite-wasm/opfs-sahpool',
      sqliteVersion: sqlite3.version.libVersion,
      fileName: ':memory:',
      fileSizeBytes: 0,
      userVersion: Number(execOn(db, 'PRAGMA user_version')[0]?.user_version ?? 0),
    }),
    exportFile: async () => sqlite3.capi.sqlite3_js_db_export(db),
    close: async () => db.close(),
  });
}
