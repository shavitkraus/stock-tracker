/// <reference lib="webworker" />
import sqlite3InitModule, { type OpfsSAHPoolDatabase, type SAHPoolUtil, type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { inspectConsoleStatement, runConsoleStatement } from './console';
import { execOn, execScript } from './executor';
import { LATEST_SCHEMA_VERSION, migrate, needsUpgrade } from './migrate';
import {
  DB_DIRECTORY,
  DB_FILE_NAME,
  DB_VFS_NAME,
  DbError,
  type DbInfo,
  type DbRequest,
  type DbResponse,
  type RestoreCommitResult,
  type RestorePreview,
  type RestoreSource,
  type SnapshotInfo,
} from './protocol';
import { cleanCopy, finishStaged, readTokenRow, stageImage, stageSource, type Staged } from './restore';
import { parseSnapshotName, SNAPSHOT_PREFIX, snapshotName, snapshotsToEvict } from './snapshots';

declare const self: DedicatedWorkerGlobalScope;

let sqlite3: Sqlite3Static | undefined;
let pool: SAHPoolUtil | undefined;
let db: OpfsSAHPoolDatabase | undefined;
let sqliteVersion = '';
/** At most one restore waits for confirmation. */
let pending: { token: string; staged: Staged } | undefined;

function requirePool(): SAHPoolUtil {
  if (!pool) throw new Error('Database is not open');
  return pool;
}

const snapshotFiles = () =>
  requirePool()
    .getFileNames()
    .filter((name) => name.startsWith(SNAPSHOT_PREFIX))
    .sort();

/** The size is part of the name, so listing reads no snapshot. */
function snapshotList(): SnapshotInfo[] {
  return snapshotFiles().map(parseSnapshotName);
}

/** Copies the database file inside OPFS and applies the retention policy (spec §13.5). */
async function snapshot(reason: string): Promise<SnapshotInfo | null> {
  if (!pool) return null;
  const bytes = pool.exportFile(DB_FILE_NAME);
  const name = snapshotName(new Date(), reason, bytes.byteLength);
  await pool.importDb(name, bytes);
  for (const old of snapshotsToEvict(snapshotFiles())) pool.unlink(old);
  return parseSnapshotName(name);
}

function dropSnapshot(name: string): void {
  if (!name.startsWith(SNAPSHOT_PREFIX)) throw new DbError('snapshot.unknown', 'Not a snapshot');
  if (snapshotFiles().includes(name)) requirePool().unlink(name);
}

/**
 * secure_delete: deleted cells (an old token value) are overwritten with zeros, not left in the
 * file. temp_store in memory: VACUUM's temporary copy never goes to a file.
 */
function openConnection(): OpfsSAHPoolDatabase {
  const conn = new (requirePool().OpfsSAHPoolDb)(DB_FILE_NAME);
  conn.exec('PRAGMA foreign_keys = ON');
  conn.exec('PRAGMA secure_delete = ON');
  conn.exec('PRAGMA temp_store = MEMORY');
  return conn;
}

/** VACUUM; failures are not fatal (the next start tries again). */
function vacuum(conn: OpfsSAHPoolDatabase): void {
  try {
    conn.exec('VACUUM');
  } catch {
    /* e.g. out of space: the file stays as it is */
  }
}

async function open(): Promise<DbInfo> {
  if (!db) {
    sqlite3 = await sqlite3InitModule();
    sqliteVersion = sqlite3.version.libVersion;
    // opfs-sahpool needs no COOP/COEP headers (GitHub Pages cannot send them).
    pool = await sqlite3.installOpfsSAHPoolVfs({ name: DB_VFS_NAME, directory: DB_DIRECTORY, initialCapacity: 16 });
    await pool.reserveMinimumCapacity(16);
    db = openConnection();
    const conn = db;
    const target = {
      userVersion: () => Number(execOn(conn, 'PRAGMA user_version')[0]?.user_version ?? 0),
      script: (sql: string) => execScript(conn, sql),
    };
    const upgrading = needsUpgrade(target.userVersion());
    if (upgrading) await snapshot('pre-migration');
    migrate(target);
    // Free pages may hold deleted bytes (an older token, rows of dropped tables): rebuild the file
    // after a migration, and once at any start where free pages exist (files written before
    // secure_delete was turned on). A clean file has no free pages, so this is usually skipped.
    const freePages = Number(execOn(conn, 'PRAGMA freelist_count')[0]?.freelist_count ?? 0);
    if (upgrading || freePages > 0) vacuum(conn);
  }
  return info();
}

function requireDb(): OpfsSAHPoolDatabase {
  if (!db) throw new Error('Database is not open');
  return db;
}

function requireSqlite(): Sqlite3Static {
  if (!sqlite3) throw new Error('Database is not open');
  return sqlite3;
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

function dropPending(): void {
  pending?.staged.db.close();
  pending = undefined;
}

function restorePreview(source: RestoreSource): RestorePreview {
  const s3 = requireSqlite();
  dropPending();
  const staged =
    source.kind === 'snapshot'
      ? (() => {
          if (!requirePool().getFileNames().includes(source.name)) throw new DbError('restore.unknown_snapshot', 'Snapshot not found');
          return stageImage(s3, requirePool().exportFile(source.name));
        })()
      : stageSource(s3, source);
  pending = { token: crypto.randomUUID(), staged };
  return {
    token: pending.token,
    fromVersion: staged.fromVersion,
    toVersion: LATEST_SCHEMA_VERSION,
    counts: staged.counts,
    foreignKeyProblems: staged.foreignKeyProblems,
    hadToken: staged.hadToken,
  };
}

/**
 * Replaces the database file with the staged copy: snapshot "pre-restore" first, keep the current
 * token, close, import the new image under the same name, reopen. The caller (backup service)
 * then writes the RESTORE audit entry and rebuilds the derived caches.
 */
async function restoreCommit(token: string): Promise<RestoreCommitResult> {
  if (!pending || pending.token !== token) throw new DbError('restore.unknown_token', 'The restore preview has expired; choose the file again');
  const { staged } = pending;
  const p = requirePool();
  const image = finishStaged(requireSqlite(), staged, readTokenRow(requireDb()));
  await snapshot('pre-restore');
  const previous = p.exportFile(DB_FILE_NAME);
  dropPending();
  db?.close();
  db = undefined;
  try {
    await p.importDb(DB_FILE_NAME, image);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    // Put the previous file back; the pre-restore snapshot is a second line of defence.
    try {
      await p.importDb(DB_FILE_NAME, previous);
      db = openConnection();
    } catch (again) {
      db = undefined;
      throw new DbError(
        'restore.broken',
        `The restore failed (${why}) and the previous database could not be put back (${again instanceof Error ? again.message : String(again)}). Reload the page; a "before restore" snapshot was kept.`,
      );
    }
    throw new DbError('restore.failed', `The restore failed and the database was left unchanged: ${why}`);
  }
  db = openConnection();
  return { fromVersion: staged.fromVersion, counts: staged.counts };
}

function close(): void {
  dropPending();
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
    case 'exportClean':
      requireDb();
      return cleanCopy(requireSqlite(), requirePool().exportFile(DB_FILE_NAME), req.settings);
    case 'vacuum':
      requireDb().exec('VACUUM');
      return null;
    case 'snapshot':
      requireDb();
      return snapshot(req.reason);
    case 'dropSnapshot':
      requireDb();
      dropSnapshot(req.name);
      return null;
    case 'listSnapshots':
      return snapshotList();
    case 'consoleInspect':
      return inspectConsoleStatement(requireSqlite(), requireDb(), req.sql, req.mode);
    case 'console':
      return runConsoleStatement(requireSqlite(), requireDb(), req.req);
    case 'restorePreview':
      requireDb();
      return restorePreview(req.source);
    case 'restoreCommit':
      return restoreCommit(req.token);
    case 'restoreCancel':
      if (pending?.token === req.token) dropPending();
      return null;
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
        code: err instanceof DbError ? err.code : undefined,
      } satisfies DbResponse),
  );
};
