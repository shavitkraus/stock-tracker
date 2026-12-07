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

/**
 * An error with a stable code that survives the worker boundary, so the UI can show a translated
 * message. Codes: `console.*` (SQL console), `restore.*` (backup restore), `snapshot.*`.
 */
export class DbError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'DbError';
    this.code = code;
  }
}

// ---------------------------------------------------------------- SQL console (spec §11.2)

export type ConsoleMode = 'read' | 'write';

export interface ConsoleRequest {
  /** Exactly one statement (a trailing semicolon and comments are fine). */
  sql: string;
  /** Positional parameters for `?` placeholders. */
  params?: SqlValue[];
  mode: ConsoleMode;
  /** Rows returned at most (default CONSOLE_MAX_ROWS); the statement still runs to the end. */
  maxRows?: number;
}

export interface ConsoleColumn {
  name: string;
  /** Declared type of a table column the result comes from, or null for expressions. */
  declaredType: string | null;
}

export interface ConsoleInspection {
  /** SQLite's own verdict (sqlite3_stmt_readonly): true for SELECT and the allowed PRAGMAs. */
  readonly: boolean;
  /** Tables the statement writes to, as reported to the authorizer (empty for reads). */
  writtenTables: string[];
}

export interface ConsoleResult extends ConsoleInspection {
  columns: ConsoleColumn[];
  /** Row values in column order. Cells holding the GitHub token are masked. */
  rows: SqlValue[][];
  /** Rows the statement produced (may exceed rows.length when truncated). */
  rowCount: number;
  truncated: boolean;
  /** Rows inserted, updated or deleted (sqlite3_changes); 0 for reads. */
  changes: number;
  elapsedMs: number;
}

export const CONSOLE_MAX_ROWS = 5000;

// ---------------------------------------------------------------- snapshots and restore (spec §13)

export interface SnapshotInfo {
  /** Opaque id; pass it to restorePreview({ snapshot }). */
  name: string;
  /** ISO-8601 UTC. */
  createdAt: string;
  /** e.g. pre-migration, sql-console, pre-restore, manual. */
  reason: string;
  sizeBytes: number;
}

export type RestoreSource =
  | { kind: 'sqlite'; bytes: Uint8Array }
  /** Text of a JSON backup (backup.ts, format "stock-tracker-backup"). */
  | { kind: 'json'; text: string }
  | { kind: 'snapshot'; name: string };

export interface RestorePreview {
  /** Pass to restoreCommit / restoreCancel. Valid until the next preview, commit or cancel. */
  token: string;
  /** Schema version of the file before migration. */
  fromVersion: number;
  /** Schema version after migration (the app's). */
  toVersion: number;
  /** Rows per table of the (migrated) file, every base table. */
  counts: Record<string, number>;
  /** Rows that break a foreign key (PRAGMA foreign_key_check); normally 0. */
  foreignKeyProblems: number;
  /** The file carried a github.token row; it is dropped on commit (the current token is kept). */
  hadToken: boolean;
}

export interface RestoreCommitResult {
  fromVersion: number;
  counts: Record<string, number>;
}

export type DbRequest =
  | { id: number; op: 'open' }
  | { id: number; op: 'exec'; sql: string; params?: SqlValue[] }
  | { id: number; op: 'info' }
  | { id: number; op: 'exportClean'; settings?: Record<string, string> }
  | { id: number; op: 'vacuum' }
  | { id: number; op: 'snapshot'; reason: string }
  | { id: number; op: 'dropSnapshot'; name: string }
  | { id: number; op: 'listSnapshots' }
  | { id: number; op: 'consoleInspect'; sql: string; mode: ConsoleMode }
  | { id: number; op: 'console'; req: ConsoleRequest }
  | { id: number; op: 'restorePreview'; source: RestoreSource }
  | { id: number; op: 'restoreCommit'; token: string }
  | { id: number; op: 'restoreCancel'; token: string }
  | { id: number; op: 'close' };

export type DbResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string; code?: string };

export const DB_DIRECTORY = '/stock-tracker-v1';
export const DB_VFS_NAME = 'stock-tracker-sahpool';
export const DB_FILE_NAME = '/stock-tracker.sqlite';

/** Settings key of the GitHub token (spec §6.4): never leaves the database. */
export const GITHUB_TOKEN_KEY = 'github.token';
/** What a masked secret looks like everywhere. */
export const MASK = '••••••••';
