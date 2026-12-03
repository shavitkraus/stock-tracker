import type { DbInfo, DbRequest, DbResponse, Row, SqlValue } from './protocol';

/** Something that can run SQL: the client itself, or an open transaction. */
export interface SqlRunner {
  exec<T extends Row = Row>(sql: string, params?: SqlValue[]): Promise<T[]>;
}

/** The only database surface the rest of the app sees. The engine behind it is hidden. */
export interface DbClient extends SqlRunner {
  /**
   * Runs `fn` inside one database transaction. Other calls on this client wait until it ends,
   * so nothing interleaves. Inside `fn` use only the `tx` runner, never the client itself.
   */
  transaction<T>(fn: (tx: SqlRunner) => Promise<T>): Promise<T>;
  info(): Promise<DbInfo>;
  exportFile(): Promise<Uint8Array>;
  /** Closes the connection. The client is unusable afterwards. */
  close(): Promise<void>;
}

/** Low-level operations an engine provides. */
export interface DbTransport {
  exec(sql: string, params?: SqlValue[]): Promise<Row[]>;
  info(): Promise<DbInfo>;
  exportFile(): Promise<Uint8Array>;
  close(): Promise<void>;
}

/** Wraps a transport with a mutex so a transaction is never interleaved with other statements. */
export function createDbClient(transport: DbTransport): DbClient {
  let queue: Promise<unknown> = Promise.resolve();

  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  }

  const tx: SqlRunner = {
    exec: <T extends Row = Row>(sql: string, params?: SqlValue[]) => transport.exec(sql, params) as Promise<T[]>,
  };

  return {
    exec: <T extends Row = Row>(sql: string, params?: SqlValue[]) =>
      exclusive(() => transport.exec(sql, params) as Promise<T[]>),
    transaction: <T>(fn: (runner: SqlRunner) => Promise<T>) =>
      exclusive(async () => {
        await transport.exec('BEGIN IMMEDIATE');
        try {
          const result = await fn(tx);
          await transport.exec('COMMIT');
          return result;
        } catch (err) {
          await transport.exec('ROLLBACK').catch(() => undefined);
          throw err;
        }
      }),
    info: () => exclusive(() => transport.info()),
    exportFile: () => exclusive(() => transport.exportFile()),
    close: () => exclusive(() => transport.close()),
  };
}

// Distributive, so each request variant keeps its own fields.
type RequestBody = DbRequest extends infer R ? (R extends DbRequest ? Omit<R, 'id'> : never) : never;

/** Opens the browser database in its dedicated worker. */
export async function openDb(): Promise<{ client: DbClient; info: DbInfo }> {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let nextId = 1;

  worker.onmessage = (event: MessageEvent<DbResponse>) => {
    const res = event.data;
    const entry = pending.get(res.id);
    if (!entry) return;
    pending.delete(res.id);
    if (res.ok) entry.resolve(res.result);
    else entry.reject(new Error(res.error));
  };
  worker.onerror = (event) => {
    const error = new Error(event.message || 'Database worker failed');
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
  };

  function call<T>(body: RequestBody): Promise<T> {
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ ...body, id } as DbRequest);
    });
  }

  const transport: DbTransport = {
    exec: (sql, params) => call({ op: 'exec', sql, params }),
    info: () => call({ op: 'info' }),
    exportFile: () => call({ op: 'export' }),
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
    return { client: createDbClient(transport), info };
  } catch (err) {
    worker.terminate();
    throw err;
  }
}
