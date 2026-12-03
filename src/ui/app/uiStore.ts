// UI state that survives navigation and restarts (spec §7.1, §7.3): language, the global account
// filter, page size and every screen's remembered filters, sort and columns. All of it lives in
// the `settings` table; it is loaded once at start so screens read it synchronously.
import { useCallback } from 'react';
import { create } from 'zustand';
import type { DbClient } from '../../db/client';
import type { AccountFilter } from '../../domain/types';
import { setSetting } from '../../services/settings';
import { applyLanguage, type Language } from '../i18n';

interface UiState {
  db: DbClient | null;
  language: Language;
  accountFilter: AccountFilter;
  pageSize: number;
  /** Remembered per-screen state, keyed by the full settings key (ui.filters.<screen> …). */
  saved: Record<string, unknown>;
  setLanguage(lang: Language): void;
  setAccountFilter(filter: AccountFilter): void;
  setPageSize(size: number): void;
  setSaved(key: string, value: unknown): void;
}

const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** Writes a setting shortly after the last change (typing in a filter box writes once). */
function persist(db: DbClient | null, key: string, value: unknown, delayMs = 400): void {
  if (!db) return;
  clearTimeout(timers.get(key));
  timers.set(
    key,
    setTimeout(() => {
      timers.delete(key);
      void setSetting(db, key, value, new Date().toISOString());
    }, delayMs),
  );
}

export const useUi = create<UiState>((set, get) => ({
  db: null,
  language: 'he',
  accountFilter: 'ALL',
  pageSize: 15,
  saved: {},
  setLanguage(language) {
    applyLanguage(language);
    set({ language });
    persist(get().db, 'ui.language', language, 0);
  },
  setAccountFilter(accountFilter) {
    set({ accountFilter });
    persist(get().db, 'ui.accountFilter', accountFilter, 0);
  },
  setPageSize(pageSize) {
    set({ pageSize });
    persist(get().db, 'ui.pageSize', pageSize, 0);
  },
  setSaved(key, value) {
    set({ saved: { ...get().saved, [key]: value } });
    persist(get().db, key, value);
  },
}));

/** Loads the UI settings at start. */
export async function loadUiState(db: DbClient): Promise<void> {
  const rows = await db.exec("SELECT key, value FROM settings WHERE key LIKE 'ui.%'");
  const values: Record<string, unknown> = {};
  for (const r of rows) {
    try {
      values[String(r.key)] = JSON.parse(String(r.value));
    } catch {
      values[String(r.key)] = String(r.value);
    }
  }
  const language: Language = values['ui.language'] === 'en' ? 'en' : 'he';
  const raw = values['ui.accountFilter'];
  // A saved account that no longer exists falls back to all accounts.
  const exists = typeof raw === 'number' && (await db.exec('SELECT 1 FROM accounts WHERE id = ?', [raw])).length > 0;
  const filter = exists ? raw : 'ALL';
  const pageSize = Number(values['ui.pageSize']);
  applyLanguage(language);
  useUi.setState({
    db,
    language,
    accountFilter: typeof filter === 'number' ? filter : 'ALL',
    pageSize: Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 15,
    saved: values,
  });
}

/**
 * State remembered in settings under `key` (e.g. `ui.filters.transactions`). Works like
 * useState; the stored value wins over `initial`.
 */
export function useSavedState<T>(key: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  const stored = useUi((s) => s.saved[key]) as T | undefined;
  const value = stored === undefined ? initial : stored;
  const setValue = useCallback(
    (next: T | ((prev: T) => T)) => {
      const { saved, setSaved } = useUi.getState();
      const prev = (saved[key] as T | undefined) ?? initial;
      setSaved(key, typeof next === 'function' ? (next as (p: T) => T)(prev) : next);
    },
    // `initial` is a default; a new object each render must not create a new setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  return [value, setValue];
}
