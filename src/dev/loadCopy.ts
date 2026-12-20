// Development only: replaces this browser's database with the copy kept on this computer, so the
// same test data can be looked at in another browser (each browser keeps its own database). Started
// by opening the dev server with `?load=copy` (see App.tsx); `?save=copy` in the browser that has the
// data writes the copy (through the dev server, vite.config.ts). The import sits behind
// import.meta.env.DEV, so this file is not part of the production build. The copy is a normal
// backup file (no GitHub token) in the git-ignored test-results folder. The ordinary restore is
// used: the file is validated first and the replaced data stays as an automatic snapshot.
import type { ServiceEnv } from '../services/core';
import { cancelRestore, commitRestore, exportDatabaseFile, previewRestoreFile } from '../services/backup';

export const COPY_PATH = '/test-results/local-copy/data.sqlite';

export interface CopyCounts {
  accounts: number;
  transactions: number;
}

/** Returns false when the owner refused. `confirm` is asked only when this browser already has data. */
export async function loadCopy(env: ServiceEnv, bytes: Uint8Array, confirm: (copy: CopyCounts, here: CopyCounts) => boolean): Promise<boolean> {
  const preview = await previewRestoreFile(env, bytes);
  const count = async (table: string) => Number((await env.db.exec(`SELECT count(*) AS n FROM ${table}`))[0]?.n ?? 0);
  const here = { accounts: await count('accounts'), transactions: await count('transactions') };
  const copy = { accounts: preview.counts.accounts ?? 0, transactions: preview.counts.transactions ?? 0 };
  if (here.accounts + here.transactions > 0 && !confirm(copy, here)) {
    await cancelRestore(env, preview.token);
    return false;
  }
  await commitRestore(env, preview.token, 'local copy');
  return true;
}

/** Writes this browser's data as the copy on this computer. */
export async function saveCopy(env: ServiceEnv): Promise<void> {
  const { bytes } = await exportDatabaseFile(env);
  const res = await fetch('/__local-copy', { method: 'POST', body: bytes as BodyInit });
  if (!res.ok) throw new Error(`The data copy was not saved (${res.status})`);
}

export async function fetchCopy(): Promise<Uint8Array> {
  const res = await fetch(COPY_PATH, { cache: 'no-store' });
  const bytes = new Uint8Array(await res.arrayBuffer());
  // The dev server answers a missing file with the app's page.
  if (!res.ok || !new TextDecoder().decode(bytes.subarray(0, 16)).startsWith('SQLite format 3')) {
    throw new Error(`No data copy on this computer (${COPY_PATH})`);
  }
  return bytes;
}

/** Runs `?load=copy` and reports to the dev server how it ended. Returns whether the data was replaced. */
export async function openCopy(env: ServiceEnv): Promise<boolean> {
  const report = async (result: object) => {
    const count = async (table: string) => Number((await env.db.exec(`SELECT count(*) AS n FROM ${table}`))[0]?.n ?? 0);
    const body = { host: location.host, browser: navigator.userAgent, ...result, accounts: await count('accounts'), transactions: await count('transactions') };
    await fetch('/__local-copy/result', { method: 'POST', body: JSON.stringify(body) });
  };
  try {
    const loaded = await loadCopy(env, await fetchCopy(), confirmInBrowser);
    await report({ loaded }).catch(() => undefined);
    return loaded;
  } catch (err) {
    await report({ loaded: false, error: String(err) }).catch(() => undefined);
    throw err;
  }
}

export function confirmInBrowser(copy: CopyCounts, here: CopyCounts): boolean {
  return window.confirm(
    [
      'להחליף את הנתונים בדפדפן הזה בעותק ששמור על המחשב?',
      '',
      `בעותק: ${copy.accounts} חשבונות, ${copy.transactions} פעולות`,
      `בדפדפן הזה כרגע: ${here.accounts} חשבונות, ${here.transactions} פעולות`,
      '',
      'הנתונים הקיימים בדפדפן נשמרים כעותק אוטומטי באזור הנתונים, ואפשר לחזור אליהם.',
    ].join('\n'),
  );
}
