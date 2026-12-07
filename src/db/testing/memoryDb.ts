// In-memory SQLite for unit tests (Node). Same schema and client semantics as the browser database,
// including the console checks, the token-free export, snapshots (kept in memory, same retention
// policy) and restore.
import sqlite3InitModule, { type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { createDbClient, createMemoryLock, type DbClient } from '../client';
import { inspectConsoleStatement, runConsoleStatement } from '../console';
import { execOn, execScript } from '../executor';
import { LATEST_SCHEMA_VERSION, migrate } from '../migrate';
import { DbError } from '../protocol';
import { cleanCopy, exportImage, finishStaged, readTokenRow, replaceContent, stageImage, stageSource, type Staged } from '../restore';
import { parseSnapshotName, SNAPSHOT_PREFIX, snapshotName, snapshotsToEvict } from '../snapshots';

let modulePromise: Promise<Sqlite3Static> | undefined;

export function loadSqlite(): Promise<Sqlite3Static> {
  modulePromise ??= sqlite3InitModule();
  return modulePromise;
}

export interface MemoryDbOptions {
  /** Clock for snapshot names (tests). */
  clock?: () => Date;
}

/** The raw image of a memory database (tests only: e.g. to check no token bytes are left). */
const rawImages = new WeakMap<DbClient, () => Uint8Array>();
export function rawImageOf(client: DbClient): Uint8Array {
  const get = rawImages.get(client);
  if (!get) throw new Error('Not a memory database');
  return get();
}

export async function openMemoryDb(opts: MemoryDbOptions = {}): Promise<DbClient> {
  const sqlite3 = await loadSqlite();
  const db = new sqlite3.oo1.DB(':memory:');
  const configure = () => {
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA secure_delete = ON');
  };
  configure();
  migrate({
    userVersion: () => Number(execOn(db, 'PRAGMA user_version')[0]?.user_version ?? 0),
    script: (sql) => execScript(db, sql),
  });
  const snapshots = new Map<string, Uint8Array>();
  let pending: { token: string; staged: Staged } | undefined;
  let tick = 0;
  const dropPending = () => {
    pending?.staged.db.close();
    pending = undefined;
  };
  const takeSnapshot = (reason: string) => {
    const bytes = exportImage(sqlite3, db);
    // Distinct names even within one millisecond.
    const at = new Date((opts.clock?.() ?? new Date()).getTime() + tick++);
    const name = snapshotName(at, reason, bytes.byteLength);
    snapshots.set(name, bytes);
    for (const old of snapshotsToEvict([...snapshots.keys()])) snapshots.delete(old);
    return parseSnapshotName(name);
  };

  const client = createDbClient({
    exec: async (sql, params) => execOn(db, sql, params),
    info: async () => ({
      engine: 'sqlite-wasm/opfs-sahpool',
      sqliteVersion: sqlite3.version.libVersion,
      fileName: ':memory:',
      fileSizeBytes: 0,
      userVersion: Number(execOn(db, 'PRAGMA user_version')[0]?.user_version ?? 0),
    }),
    exportClean: async (settings) => cleanCopy(sqlite3, exportImage(sqlite3, db), settings),
    vacuum: async () => {
      db.exec('VACUUM');
    },
    snapshot: async (reason) => takeSnapshot(reason),
    dropSnapshot: async (name) => {
      if (!name.startsWith(SNAPSHOT_PREFIX)) throw new DbError('snapshot.unknown', 'Not a snapshot');
      snapshots.delete(name);
    },
    listSnapshots: async () => [...snapshots.keys()].sort().map(parseSnapshotName),
    consoleInspect: async (sql, mode) => inspectConsoleStatement(sqlite3, db, sql, mode),
    console: async (req) => runConsoleStatement(sqlite3, db, req),
    restorePreview: async (source) => {
      dropPending();
      let staged: Staged;
      if (source.kind === 'snapshot') {
        const bytes = snapshots.get(source.name);
        if (!bytes) throw new DbError('restore.unknown_snapshot', 'Snapshot not found');
        staged = stageImage(sqlite3, bytes);
      } else {
        staged = stageSource(sqlite3, source);
      }
      pending = { token: `restore-${tick++}`, staged };
      return {
        token: pending.token,
        fromVersion: staged.fromVersion,
        toVersion: LATEST_SCHEMA_VERSION,
        counts: staged.counts,
        foreignKeyProblems: staged.foreignKeyProblems,
        hadToken: staged.hadToken,
      };
    },
    restoreCommit: async (token) => {
      if (!pending || pending.token !== token) throw new DbError('restore.unknown_token', 'The restore preview has expired');
      const { staged } = pending;
      const image = finishStaged(sqlite3, staged, readTokenRow(db));
      takeSnapshot('pre-restore');
      dropPending();
      replaceContent(sqlite3, db, image);
      configure();
      return { fromVersion: staged.fromVersion, counts: staged.counts };
    },
    restoreCancel: async (token) => {
      if (pending?.token === token) dropPending();
    },
    close: async () => {
      dropPending();
      db.close();
    },
  }, { withLock: createMemoryLock() }); // in-process only: tests must not share a lock across databases
  rawImages.set(client, () => exportImage(sqlite3, db));
  return client;
}
