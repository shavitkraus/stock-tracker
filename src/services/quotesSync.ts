// Keeping prices, the symbol list and the USD/ILS rate current (spec §5.1, §6.4).
import type { SqlRunner } from '../db/client';
import type { ServiceEnv } from './core';
import { recordRate } from './fx';
import {
  detectRepoFromUrl,
  readQuotesFile,
  updateNow,
  writeSymbolsFile,
  type GithubConfig,
  type QuotesFile,
} from './github';
import { applyQuotes, type ApplyQuotesResult } from './securities';
import { getSetting, setSetting } from './settings';

export const SETTING = {
  owner: 'github.owner',
  repo: 'github.repo',
  token: 'github.token',
  pollMinutes: 'quotes.pollMinutes',
  generatedAt: 'quotes.generatedAt',
  syncedSymbols: 'quotes.syncedSymbols',
} as const;

/** The repository to read from: saved settings, else detected from the page address. */
export async function loadGithubConfig(r: SqlRunner, href: string = globalThis.location?.href ?? ''): Promise<GithubConfig | null> {
  const detected = detectRepoFromUrl(href);
  const owner = ((await getSetting<string>(r, SETTING.owner)) || detected?.owner || '').trim();
  const repo = ((await getSetting<string>(r, SETTING.repo)) || detected?.repo || '').trim();
  const token = ((await getSetting<string>(r, SETTING.token)) || '').trim();
  if (!owner || !repo) return null;
  return { owner, repo, token: token || undefined };
}

/**
 * Saves (or, with null / empty, removes) the GitHub token, then rebuilds the database file so the
 * old value leaves no trace in free pages (secure_delete already overwrites deleted cells; the
 * VACUUM is the second safeguard). Use this rather than setSetting for the token.
 */
export async function setGithubToken(env: ServiceEnv, token: string | null): Promise<void> {
  const value = token?.trim() ?? '';
  if (value) await setSetting(env.db, SETTING.token, value, new Date().toISOString());
  else await env.db.exec('DELETE FROM settings WHERE key = ?', [SETTING.token]);
  await env.db.vacuum();
}

/** The quote symbols the workflow should fetch: every non-custom security with a symbol. */
export async function currentSymbols(r: SqlRunner): Promise<string[]> {
  const rows = await r.exec('SELECT DISTINCT quote_symbol AS s FROM securities WHERE is_custom = 0 AND quote_symbol IS NOT NULL ORDER BY s');
  return rows.map((row) => String(row.s));
}

export interface SymbolSyncResult {
  /** True when symbols.json already matched or was written now. */
  synced: boolean;
  /** The list differs from what was last written and there is no token to write it. */
  pendingManual: boolean;
  symbols: string[];
}

/** Writes symbols.json when the set of quote symbols changed since the last write (spec §6.4). */
export async function syncSymbols(env: ServiceEnv, cfg: GithubConfig | null, { force = false } = {}): Promise<SymbolSyncResult> {
  const symbols = await currentSymbols(env.db);
  const last = (await getSetting<string[]>(env.db, SETTING.syncedSymbols)) ?? null;
  const same = last !== null && last.length === symbols.length && last.every((s, i) => s === symbols[i]);
  if (same && !force) return { synced: true, pendingManual: false, symbols };
  if (!cfg?.token) return { synced: false, pendingManual: true, symbols };
  await writeSymbolsFile(cfg, symbols);
  await setSetting(env.db, SETTING.syncedSymbols, symbols, new Date().toISOString());
  return { synced: true, pendingManual: false, symbols };
}

export interface QuotesSyncResult extends ApplyQuotesResult {
  generatedAt: string;
}

async function apply(env: ServiceEnv, file: QuotesFile, only?: readonly string[]): Promise<QuotesSyncResult> {
  const result = await applyQuotes(env, file, { only });
  await setSetting(env.db, SETTING.generatedAt, file.generatedAt, new Date().toISOString());
  if (file.fx.status !== 'OK') await refreshRateFromFrankfurter(env).catch(() => undefined);
  return { ...result, generatedAt: file.generatedAt };
}

/** Reads quotes.json and applies it (app start, every poll). */
export async function pollQuotes(env: ServiceEnv, cfg: GithubConfig): Promise<QuotesSyncResult> {
  return apply(env, await readQuotesFile(cfg));
}

/**
 * "Update now" (spec §6.4): sync the symbol list, trigger the workflow, wait for a new
 * quotes.json and apply it. Without a token it only re-reads the file. Null on timeout.
 * With `symbols` (one row's "Update now") the workflow fetches only those and only those
 * securities are updated; the rest keep their prices.
 */
export async function updatePricesNow(
  env: ServiceEnv,
  cfg: GithubConfig,
  onProgress?: (elapsedMs: number) => void,
  { symbols }: { symbols?: readonly string[] } = {},
): Promise<QuotesSyncResult | null> {
  if (cfg.token) await syncSymbols(env, cfg);
  let previous: string | null = null;
  try {
    previous = (await readQuotesFile(cfg, { fresh: Boolean(cfg.token) })).generatedAt;
  } catch {
    // no quotes.json yet
  }
  const only = symbols?.length ? [...symbols] : undefined;
  const file = await updateNow(cfg, previous, { onPoll: onProgress, symbols: only });
  return file ? apply(env, file, only) : null;
}

const FRANKFURTER_URL = 'https://api.frankfurter.dev/v2/rates?base=USD&quotes=ILS&providers=boi';

/** Second rate source (spec §5.1): the Bank of Israel rate through Frankfurter, from the browser. */
export async function refreshRateFromFrankfurter(env: ServiceEnv, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const res = await fetchImpl(FRANKFURTER_URL, { cache: 'no-store' });
  if (!res.ok) return false;
  const body = (await res.json()) as unknown;
  const entry = Array.isArray(body) ? (body as { date?: string; quote?: string; rate?: number }[]).find((e) => e.quote === 'ILS') : null;
  if (!entry || typeof entry.rate !== 'number' || !(entry.rate > 0) || typeof entry.date !== 'string') return false;
  await recordRate(env.db, { rate: entry.rate, rateDate: entry.date, source: 'FRANKFURTER_BOI', fetchedAt: new Date().toISOString() });
  return true;
}
