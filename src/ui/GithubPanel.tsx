import { useEffect, useState } from 'react';
import type { DbClient } from '../db/client';
import {
  detectRepoFromUrl,
  readQuotesFile,
  testConnection,
  updateNow,
  writeSymbolsFile,
  type GithubConfig,
} from '../services/github';

// M0 diagnostics for the GitHub integration. Temporary: becomes part of Settings (§9.12) in M2.

const M0_SYMBOLS = ['NVDA', 'SPY', 'TEVA.TA'];
const KEYS = { owner: 'github.owner', repo: 'github.repo', token: 'github.token' } as const;

export function GithubPanel({ db }: { db: DbClient }) {
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState('');

  useEffect(() => {
    void (async () => {
      const rows = await db.exec("SELECT key, value FROM settings WHERE key LIKE 'github.%'");
      const saved = new Map(rows.map((r) => [String(r.key), String(r.value)]));
      const detected = detectRepoFromUrl(window.location.href);
      setOwner(saved.get(KEYS.owner) ?? detected?.owner ?? '');
      setRepo(saved.get(KEYS.repo) ?? detected?.repo ?? '');
      setToken(saved.get(KEYS.token) ?? '');
    })();
  }, [db]);

  const cfg: GithubConfig = { owner: owner.trim(), repo: repo.trim(), token: token.trim() || undefined };

  async function save() {
    const now = new Date().toISOString();
    for (const [key, value] of [
      [KEYS.owner, cfg.owner],
      [KEYS.repo, cfg.repo],
      [KEYS.token, cfg.token ?? ''],
    ] as const) {
      await db.exec(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [key, value, now],
      );
    }
  }

  async function run(label: string, action: () => Promise<unknown>) {
    setBusy(true);
    setOutput(`${label}…`);
    try {
      await save();
      const result = await action();
      setOutput(`${label}: OK\n${result === undefined ? '' : JSON.stringify(result, null, 2)}`);
    } catch (err) {
      setOutput(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  }

  const ready = cfg.owner !== '' && cfg.repo !== '';
  const button = 'min-h-11 rounded bg-blue-600 px-4 text-white disabled:opacity-50';
  const input = 'min-h-11 w-full rounded border border-slate-300 px-3';

  return (
    <section className="mt-8 border-t border-slate-200 pt-6">
      <h2 className="text-lg font-semibold">חיבור ל-GitHub</h2>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <label className="block">
          <span className="text-sm">בעלים (owner)</span>
          <input className={input} dir="ltr" value={owner} onChange={(e) => setOwner(e.target.value)} />
        </label>
        <label className="block">
          <span className="text-sm">מאגר (repo)</span>
          <input className={input} dir="ltr" value={repo} onChange={(e) => setRepo(e.target.value)} />
        </label>
        <label className="block">
          <span className="text-sm">טוקן</span>
          <input
            className={input}
            dir="ltr"
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={button} disabled={busy || !ready} onClick={() => run('בדיקת חיבור', () => testConnection(cfg))}>
          בדיקת חיבור
        </button>
        <button type="button" className={button} disabled={busy || !ready} onClick={() => run('קריאת quotes.json', () => readQuotesFile(cfg))}>
          קריאת מחירים
        </button>
        <button
          type="button"
          className={button}
          disabled={busy || !ready || !cfg.token}
          onClick={() => run('כתיבת symbols.json', () => writeSymbolsFile(cfg, M0_SYMBOLS))}
        >
          כתיבת סימולים ({M0_SYMBOLS.join(', ')})
        </button>
        <button
          type="button"
          className={button}
          disabled={busy || !ready || !cfg.token}
          onClick={() =>
            run('עדכון עכשיו', async () => {
              let previous: string | null = null;
              try {
                previous = (await readQuotesFile(cfg, { fresh: true })).generatedAt;
              } catch {
                // first run: no quotes.json yet
              }
              const file = await updateNow(cfg, previous, {
                onPoll: (ms) => setOutput(`עדכון עכשיו… ${Math.round(ms / 1000)} שניות`),
              });
              if (!file) throw new Error('ה-workflow לא סיים תוך 4 דקות');
              return file;
            })
          }
        >
          עדכון עכשיו
        </button>
      </div>
      {output && (
        <pre className="mt-3 max-h-96 overflow-auto rounded bg-slate-100 p-3 text-sm" dir="ltr" data-testid="github-output">
          {output}
        </pre>
      )}
    </section>
  );
}
