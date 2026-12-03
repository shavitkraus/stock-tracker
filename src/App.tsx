import { useCallback, useEffect, useRef, useState } from 'react';
import { openDb, type DbClient } from './db/client';
import { takeOverInstance, tryAcquireInstance, type InstanceHandle } from './db/instanceGuard';
import type { DbInfo } from './db/protocol';
import { GithubPanel } from './ui/GithubPanel';

// M0 diagnostics page. Temporary: its content moves into Settings (§9.12) in M2,
// where the strings go through i18n.

type State =
  | { kind: 'starting' }
  | { kind: 'blocked' }
  | { kind: 'released' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; info: DbInfo; bootCount: number; persisted: boolean | null };

export function App() {
  const [state, setState] = useState<State>({ kind: 'starting' });
  const dbRef = useRef<DbClient | null>(null);
  const handleRef = useRef<InstanceHandle | null>(null);

  const onTakeoverRequested = useCallback(() => {
    const db = dbRef.current;
    dbRef.current = null;
    void (async () => {
      try {
        await db?.close();
      } finally {
        handleRef.current?.release();
        handleRef.current = null;
        setState({ kind: 'released' });
      }
    })();
  }, []);

  const start = useCallback(
    async (handle: InstanceHandle) => {
      handleRef.current = handle;
      try {
        const { client } = await openDb();
        dbRef.current = client;
        const now = new Date().toISOString();
        await client.exec(
          `INSERT INTO settings (key, value, updated_at) VALUES ('diag.bootCount', '1', ?)
           ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1, updated_at = excluded.updated_at`,
          [now],
        );
        const rows = await client.exec("SELECT value FROM settings WHERE key = 'diag.bootCount'");
        const info = await client.info();
        const persisted = navigator.storage?.persist ? await navigator.storage.persist() : null;
        setState({ kind: 'ready', info, bootCount: Number(rows[0]?.value ?? 0), persisted });
      } catch (err) {
        handle.release();
        handleRef.current = null;
        setState({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
      }
    },
    [],
  );

  // The connection lives for the whole page lifetime, so start exactly once
  // (StrictMode runs effects twice in development).
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void tryAcquireInstance(onTakeoverRequested).then((handle) => {
      if (handle) void start(handle);
      else setState({ kind: 'blocked' });
    });
  }, [onTakeoverRequested, start]);

  const useHere = useCallback(() => {
    setState({ kind: 'starting' });
    void takeOverInstance(onTakeoverRequested).then(start);
  }, [onTakeoverRequested, start]);

  return (
    <main className="mx-auto max-w-3xl p-4">
      <h1 className="text-2xl font-semibold">Stock Tracker</h1>
      <p className="mt-1 text-sm text-slate-600">M0 — בדיקת תשתית</p>

      {state.kind === 'starting' && <p className="mt-6">פותח את מסד הנתונים…</p>}

      {state.kind === 'blocked' && (
        <section className="mt-6 rounded border border-amber-400 bg-amber-50 p-4">
          <p>האפליקציה כבר פתוחה בלשונית אחרת.</p>
          <button
            type="button"
            className="mt-3 min-h-11 rounded bg-blue-600 px-4 text-white"
            onClick={useHere}
          >
            השתמש כאן
          </button>
        </section>
      )}

      {state.kind === 'released' && (
        <section className="mt-6 rounded border border-slate-300 bg-slate-50 p-4">
          <p>האפליקציה הועברה ללשונית אחרת. מסד הנתונים נסגר בלשונית זו.</p>
          <button
            type="button"
            className="mt-3 min-h-11 rounded bg-blue-600 px-4 text-white"
            onClick={useHere}
          >
            השתמש כאן
          </button>
        </section>
      )}

      {state.kind === 'error' && (
        <section className="mt-6 rounded border border-red-400 bg-red-50 p-4" role="alert">
          <p className="font-medium">פתיחת מסד הנתונים נכשלה</p>
          <pre className="mt-2 whitespace-pre-wrap text-sm" dir="ltr">
            {state.message}
          </pre>
        </section>
      )}

      {state.kind === 'ready' && (
        <dl className="mt-6 grid grid-cols-[auto_1fr] gap-x-6 gap-y-2" data-testid="diagnostics">
          <dt>מנוע</dt>
          <dd dir="ltr" className="text-end">{state.info.engine}</dd>
          <dt>גרסת SQLite</dt>
          <dd dir="ltr" className="text-end">{state.info.sqliteVersion}</dd>
          <dt>קובץ</dt>
          <dd dir="ltr" className="text-end">
            {state.info.fileName} ({state.info.fileSizeBytes.toLocaleString()} bytes)
          </dd>
          <dt>גרסת סכימה</dt>
          <dd dir="ltr" className="text-end" data-testid="schema-version">{state.info.userVersion}</dd>
          <dt>מספר פתיחות (נשמר במסד)</dt>
          <dd dir="ltr" className="text-end" data-testid="boot-count">{state.bootCount}</dd>
          <dt>אחסון קבוע (persist)</dt>
          <dd className="text-end">
            {state.persisted === null ? 'לא נתמך' : state.persisted ? 'אושר' : 'לא אושר'}
          </dd>
        </dl>
      )}

      {state.kind === 'ready' && dbRef.current && <GithubPanel db={dbRef.current} />}
    </main>
  );
}
