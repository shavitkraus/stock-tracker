// Price polling and "Update now" for the UI (spec §6.4): poll at start, every
// quotes.pollMinutes, and when the tab becomes visible after more than 10 minutes.
import { useEffect } from 'react';
import { create } from 'zustand';
import type { ServiceEnv } from '../../services/core';
import { getSetting } from '../../services/settings';
import { loadGithubConfig, pollQuotes, refreshRateFromFrankfurter, SETTING, syncSymbols, updatePricesNow, type QuotesSyncResult } from '../../services/quotesSync';
import { queryClient } from './env';

interface QuotesState {
  generatedAt: string | null;
  busy: boolean;
  /** Seconds elapsed while waiting for the workflow. */
  waitingSeconds: number | null;
  lastResult: QuotesSyncResult | null;
  error: string | null;
  timedOut: boolean;
  noRepo: boolean;
}

export const useQuotes = create<QuotesState>(() => ({
  generatedAt: null,
  busy: false,
  waitingSeconds: null,
  lastResult: null,
  error: null,
  timedOut: false,
  noRepo: false,
}));

let lastPollAt = 0;

async function run(env: ServiceEnv, mode: 'poll' | 'now'): Promise<void> {
  if (useQuotes.getState().busy) return;
  useQuotes.setState({ busy: true, error: null, timedOut: false, waitingSeconds: null });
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
        : await updatePricesNow(env, cfg, (ms) => useQuotes.setState({ waitingSeconds: Math.round(ms / 1000) }));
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

/** Starts polling for the lifetime of the app shell. */
export function useQuotesPolling(env: ServiceEnv): void {
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    let cancelled = false;
    void (async () => {
      const stored = await getSetting<string>(env.db, SETTING.generatedAt);
      if (stored) useQuotes.setState({ generatedAt: stored });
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
  }, [env]);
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
