// Message protocol between the UI thread and the database worker.
// The repository layer talks only to DbClient (client.ts), so the engine behind
// the worker (sqlite-wasm on opfs-sahpool, or the sql.js fallback) can change freely.

export type SqlValue = string | number | null | bigint | Uint8Array;
export type Row = Record<string, SqlValue>;

export interface DbInfo {
  engine: 'sqlite-wasm/opfs-sahpool' | 'sql.js/indexeddb';
  sqliteVersion: string;
  fileName: string;
  fileSizeBytes: number;
  userVersion: number;
}

export type DbRequest =
  | { id: number; op: 'open' }
  | { id: number; op: 'exec'; sql: string; params?: SqlValue[] }
  | { id: number; op: 'info' }
  | { id: number; op: 'export' }
  | { id: number; op: 'close' };

export type DbResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string };

export const DB_DIRECTORY = '/stock-tracker-v1';
export const DB_VFS_NAME = 'stock-tracker-sahpool';
export const DB_FILE_NAME = '/stock-tracker.sqlite';
