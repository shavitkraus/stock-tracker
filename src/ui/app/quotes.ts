// Price polling and "Update now" for the UI (spec §6.4): poll at start, every
// quotes.pollMinutes, and when the tab becomes visible after more than 10 minutes. Polling runs in
// the leader tab only (src/db/tabs.ts); "Update now" works in any tab.
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ServiceEnv } from '../../services/core';
import { getSetting } from '../../services/settings';
import { loadGithubConfig, pollQuotes, refreshRateFromFrankfurter, SETTING, syncSymbols, updatePricesNow, type QuotesSyncResult } from '../../services/quotesSync';
import { queryClient } from './env';
import { useInstanceRole, useIsLeader } from './instanceRole';

interface QuotesState {
  generatedAt: string | null;
  busy: boolean;
  /** Seconds elapsed while waiting for the workflow. */
  waitingSeconds: number | null;
  lastResult: QuotesSyncResult | null;
  error: string | null;
  timedOut: boolean;
  noRepo: boolean;
  /** The quote symbol of a one-security "Update now" in progress or last run; null = all. */
  target: string | null;
}

export const useQuotes = create<QuotesState>(() => ({
  generatedAt: null,
  busy: false,
  waitingSeconds: null,
  lastResult: null,
  error: null,
  timedOut: false,
  noRepo: false,
  target: null,
}));

let lastPollAt = 0;

async function run(env: ServiceEnv, mode: 'poll' | 'now', symbol?: string): Promise<void> {
  if (useQuotes.getState().busy) return;
  useQuotes.setState({ busy: true, error: null, timedOut: false, waitingSeconds: null, ...(mode === 'now' ? { target: symbol ?? null } : {}) });
  try {
    const cfg = await loadGithubConfig(env.db);
    if (!cfg) {
      useQuotes.setState({ noRepo: true });
      await refreshRateFromFrankfurter(env).catch(() => false);
      return;
    }
    useQuotes.setState({ noRepo: false });
    const result =
      mode === 'poll'
        ? await pollQuotes(env, cfg)
        : await updatePricesNow(env, cfg, (ms) => useQuotes.setState({ waitingSeconds: Math.round(ms / 1000) }), {
            symbols: symbol ? [symbol] : undefined,
          });
    if (result) useQuotes.setState({ generatedAt: result.generatedAt, lastResult: result });
    else useQuotes.setState({ timedOut: true });
  } catch (err) {
    useQuotes.setState({ error: err instanceof Error ? err.message : String(err) });
    await refreshRateFromFrankfurter(env).catch(() => false);
  } finally {
    lastPollAt = Date.now();
    useQuotes.setState({ busy: false, waitingSeconds: null });
    await queryClient.invalidateQueries();
  }
}

export const pollNow = (env: ServiceEnv) => run(env, 'poll');
export const updateNowAll = (env: ServiceEnv) => run(env, 'now');
/** "Update now" for one security: the workflow fetches only this quote symbol. */
export const updateNowFor = (env: ServiceEnv, quoteSymbol: string) => run(env, 'now', quoteSymbol);

/**
 * Starts polling for the lifetime of the app shell, in the leader tab only (several tabs must not
 * poll at once). Every tab shows the stored `generatedAt`, re-read after another tab wrote.
 */
export function useQuotesPolling(env: ServiceEnv): void {
  const leader = useIsLeader();
  const changes = useInstanceRole((s) => s.changes);
  useEffect(() => {
    let cancelled = false;
    void getSetting<string>(env.db, SETTING.generatedAt).then(
      (stored) => {
        if (stored && !cancelled) useQuotes.setState({ generatedAt: stored });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [env, changes]);

  useEffect(() => {
    if (!leader) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    let cancelled = false;
    void (async () => {
      const minutes = Number((await getSetting<number>(env.db, SETTING.pollMinutes)) ?? 60) || 60;
      if (cancelled) return;
      void pollNow(env);
      timer = setInterval(() => void pollNow(env), minutes * 60_000);
    })();
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastPollAt > 10 * 60_000) void pollNow(env);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [env, leader]);
}

/**
 * After a security is added, edited or deleted: write symbols.json if the symbol set changed and
 * a token is configured (spec §6.4). Best effort — a failure is shown in Settings, never blocks
 * the save.
 */
export async function syncSymbolsQuietly(env: ServiceEnv): Promise<void> {
  try {
    const cfg = await loadGithubConfig(env.db);
    if (cfg?.token) await syncSymbols(env, cfg);
  } catch (err) {
    useQuotes.setState({ error: err instanceof Error ? err.message : String(err) });
  }
}
