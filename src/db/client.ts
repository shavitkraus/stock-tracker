import {
  DbError,
  type ConsoleInspection,
  type ConsoleMode,
  type ConsoleRequest,
  type ConsoleResult,
  type DbInfo,
  type DbRequest,
  type DbResponse,
  type RestoreCommitResult,
  type RestorePreview,
  type RestoreSource,
  type Row,
  type SnapshotInfo,
  type SqlValue,
} from './protocol';

/** Something that can run SQL: the client itself, or an open transaction. */
export interface SqlRunner {
  exec<T extends Row = Row>(sql: string, params?: SqlValue[]): Promise<T[]>;
}

/** The runner handed to a transaction: plain SQL plus a checked SQL-console statement. */
export interface TxRunner extends SqlRunner {
  /** One console statement inside this transaction (write statements need it). See console.ts. */
  console(req: ConsoleRequest): Promise<ConsoleResult>;
}

/** The only database surface the rest of the app sees. The engine behind it is hidden. */
export interface DbClient extends SqlRunner {
  /**
   * Runs `fn` inside one database transaction. Other calls on this client wait until it ends,
   * so nothing interleaves. Inside `fn` use only the `tx` runner, never the client itself.
   */
  transaction<T>(fn: (tx: TxRunner) => Promise<T>): Promise<T>;
  info(): Promise<DbInfo>;
  /**
   * The whole database as a `.sqlite` image WITHOUT the GitHub token (row removed, file vacuumed).
   * The raw file is never handed out (spec §6.4, addendum F). `settings` (key → JSON text) are
   * written into the copy only, e.g. `backup.lastAt` of the backup being made; the live database
   * is not changed. Throws DbError `export.token_found` if the token's bytes are still in the copy.
   */
  exportClean(settings?: Record<string, string>): Promise<Uint8Array>;
  /**
   * Rebuilds the database file (VACUUM) so no deleted bytes remain in free pages. Call after the
   * GitHub token was changed or cleared. secure_delete is on, so this is a second safeguard.
   */
  vacuum(): Promise<void>;
  /**
   * Copies the database inside OPFS (last 5 kept, but the newest "pre-restore" and "pre-migration"
   * are never evicted by other snapshots). Null when the engine keeps no snapshots.
   */
  snapshot(reason: string): Promise<SnapshotInfo | null>;
  /** Deletes one snapshot (e.g. a console snapshot whose statement changed nothing). */
  dropSnapshot(name: string): Promise<void>;
  /** Oldest first. */
  listSnapshots(): Promise<SnapshotInfo[]>;
  /** Checks a console statement without running it; throws DbError `console.*` when refused. */
  consoleInspect(sql: string, mode: ConsoleMode): Promise<ConsoleInspection>;
  /** Runs a read-only console statement outside a transaction (writes are refused here). */
  console(req: ConsoleRequest): Promise<ConsoleResult>;
  /** Validates and stages a restore; nothing changes until restoreCommit. */
  restorePreview(source: RestoreSource): Promise<RestorePreview>;
  /** Replaces the database with the staged copy (snapshot "pre-restore" first, token kept). */
  restoreCommit(token: string): Promise<RestoreCommitResult>;
  restoreCancel(token: string): Promise<void>;
  /** Closes the connection. The client is unusable afterwards. */
  close(): Promise<void>;
}

/** Low-level operations an engine provides. */
export interface DbTransport {
  exec(sql: string, params?: SqlValue[]): Promise<Row[]>;
  info(): Promise<DbInfo>;
  exportClean(settings?: Record<string, string>): Promise<Uint8Array>;
  vacuum(): Promise<void>;
  snapshot(reason: string): Promise<SnapshotInfo | null>;
  dropSnapshot(name: string): Promise<void>;
  listSnapshots(): Promise<SnapshotInfo[]>;
  consoleInspect(sql: string, mode: ConsoleMode): Promise<ConsoleInspection>;
  console(req: ConsoleRequest): Promise<ConsoleResult>;
  restorePreview(source: RestoreSource): Promise<RestorePreview>;
  restoreCommit(token: string): Promise<RestoreCommitResult>;
  restoreCancel(token: string): Promise<void>;
  close(): Promise<void>;
}

/** Runs `fn` while holding an exclusive lock; resolves or rejects with its result. */
export type WithLock = <T>(fn: () => Promise<T>) => Promise<T>;

/** Name of the cross-tab Web Lock held for every exclusive database operation. */
export const DB_OP_LOCK = 'stock-tracker-db-op';

/** An in-tab promise queue: serialises calls within one JavaScript realm only. */
export function createMemoryLock(): WithLock {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  };
}

/** The cross-tab Web Lock when the platform has one, else an in-tab queue (e.g. Node tests). */
function defaultLock(): WithLock {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (!locks) return createMemoryLock();
  return <T>(fn: () => Promise<T>) => locks.request(DB_OP_LOCK, () => fn()) as Promise<T>;
}

/** What a successful write changed: ordinary data, or the whole database (restore). */
export type WriteKind = 'data' | 'restore';

export interface DbClientOptions {
  /** Serialises operations (default: the cross-tab Web Lock DB_OP_LOCK, else an in-tab queue). */
  withLock?: WithLock;
  /** Called after a successful write: a committed transaction, a writing exec, snapshot changes, restore. */
  onWrite?: (kind: WriteKind) => void;
}

/** Statements that only read; everything else run through `exec` counts as a write. */
const READ_ONLY_SQL = /^\s*(SELECT|PRAGMA|EXPLAIN|VALUES)\b/i;

/**
 * Wraps a transport with a lock so a transaction is never interleaved with other statements,
 * neither from this tab nor (with the Web Lock) from another tab of the app.
 */
export function createDbClient(transport: DbTransport, options: DbClientOptions = {}): DbClient {
  const exclusive = options.withLock ?? defaultLock();
  const wrote = (kind: WriteKind) => {
    try {
      options.onWrite?.(kind);
    } catch (err) {
      console.warn('onWrite failed', err);
    }
  };

  const tx: TxRunner = {
    exec: <T extends Row = Row>(sql: string, params?: SqlValue[]) => transport.exec(sql, params) as Promise<T[]>,
    console: (req) => transport.console(req),
  };

  // Rows changed on the connection so far. Read under the lock, so the difference across an
  // operation is that operation's own changes. Only real changes are announced to other tabs:
  // announcing reads (e.g. the read transaction of loadAppData) made tabs refresh each other
  // in an endless loop.
  const totalChanges = async () => Number((await transport.exec('SELECT total_changes() AS n'))[0]?.n ?? 0);

  return {
    exec: <T extends Row = Row>(sql: string, params?: SqlValue[]) =>
      exclusive(async () => {
        if (READ_ONLY_SQL.test(sql)) return (await transport.exec(sql, params)) as T[];
        const before = await totalChanges();
        const rows = (await transport.exec(sql, params)) as T[];
        if ((await totalChanges()) !== before) wrote('data');
        return rows;
      }),
    transaction: <T>(fn: (runner: TxRunner) => Promise<T>) =>
      exclusive(async () => {
        const before = await totalChanges();
        await transport.exec('BEGIN IMMEDIATE');
        let result: T;
        try {
          result = await fn(tx);
          await transport.exec('COMMIT');
        } catch (err) {
          await transport.exec('ROLLBACK').catch(() => undefined);
          throw err;
        }
        if ((await totalChanges()) !== before) wrote('data');
        return result;
      }),
    info: () => exclusive(() => transport.info()),
    exportClean: (settings) => exclusive(() => transport.exportClean(settings)),
    vacuum: () => exclusive(() => transport.vacuum()),
    snapshot: (reason) =>
      exclusive(async () => {
        const info = await transport.snapshot(reason);
        wrote('data');
        return info;
      }),
    dropSnapshot: (name) =>
      exclusive(async () => {
        await transport.dropSnapshot(name);
        wrote('data');
      }),
    listSnapshots: () => exclusive(() => transport.listSnapshots()),
    consoleInspect: (sql, mode) => exclusive(() => transport.consoleInspect(sql, mode)),
    console: (req) => exclusive(() => transport.console(req)),
    restorePreview: (source) => exclusive(() => transport.restorePreview(source)),
    restoreCommit: (token) =>
      exclusive(async () => {
        const result = await transport.restoreCommit(token);
        wrote('restore');
        return result;
      }),
    restoreCancel: (token) => exclusive(() => transport.restoreCancel(token)),
    close: () => exclusive(() => transport.close()),
  };
}

// Distributive, so each request variant keeps its own fields.
export type RequestBody = DbRequest extends infer R ? (R extends DbRequest ? Omit<R, 'id'> : never) : never;

/** Opens the browser database in its dedicated worker (only the leader tab does this, see tabs.ts). */
export async function openWorkerTransport(): Promise<{ transport: DbTransport; info: DbInfo }> {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let nextId = 1;

  worker.onmessage = (event: MessageEvent<DbResponse>) => {
    const res = event.data;
    const entry = pending.get(res.id);
    if (!entry) return;
    pending.delete(res.id);
    if (res.ok) entry.resolve(res.result);
    else entry.reject(res.code ? new DbError(res.code, res.error) : new Error(res.error));
  };
  worker.onerror = (event) => {
    const error = new Error(event.message || 'Database worker failed');
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };

  function call<T>(body: RequestBody, transfer: Transferable[] = []): Promise<T> {
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ ...body, id } as DbRequest, transfer);
    });
  }

  const transport: DbTransport = {
    exec: (sql, params) => call({ op: 'exec', sql, params }),
    info: () => call({ op: 'info' }),
    exportClean: (settings) => call({ op: 'exportClean', settings }),
    vacuum: async () => {
      await call({ op: 'vacuum' });
    },
    snapshot: (reason) => call({ op: 'snapshot', reason }),
    dropSnapshot: async (name) => {
      await call({ op: 'dropSnapshot', name });
    },
    listSnapshots: () => call({ op: 'listSnapshots' }),
    consoleInspect: (sql, mode) => call({ op: 'consoleInspect', sql, mode }),
    console: (req) => call({ op: 'console', req }),
    restorePreview: (source) => call({ op: 'restorePreview', source }),
    restoreCommit: (token) => call({ op: 'restoreCommit', token }),
    restoreCancel: async (token) => {
      await call({ op: 'restoreCancel', token });
    },
    close: async () => {
      try {
        await call({ op: 'close' });
      } finally {
        worker.terminate();
      }
    },
  };

  try {
    const info = await call<DbInfo>({ op: 'open' });
    return { transport, info };
  } catch (err) {
    worker.terminate();
    throw err;
  }
}
