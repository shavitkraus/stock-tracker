import type { DbInfo, DbRequest, DbResponse, Row, SqlValue } from './protocol';

/** The only database surface the rest of the app sees. */
export interface DbClient {
  exec<T extends Row = Row>(sql: string, params?: SqlValue[]): Promise<T[]>;
  info(): Promise<DbInfo>;
  exportFile(): Promise<Uint8Array>;
  /** Closes the connection and stops the worker. The client is unusable afterwards. */
  close(): Promise<void>;
}

// Distributive, so each request variant keeps its own fields.
type RequestBody = DbRequest extends infer R ? (R extends DbRequest ? Omit<R, 'id'> : never) : never;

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

  const client: DbClient = {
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
    return { client, info };
  } catch (err) {
    worker.terminate();
    throw err;
  }
}
