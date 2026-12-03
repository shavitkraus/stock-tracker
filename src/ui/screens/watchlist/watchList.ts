// Pure logic of the Watchlist (spec §9.6): filters, the distance to the alert, the form's
// prefill and the item just saved (kept visible after returning to the list).
import { addMonths } from '../../../domain/dates';
import { resolveRange } from '../../components/filters';
import { watchAlertReached } from '../../../domain/reminders';
import type { AlertDirection, Security, WatchItem } from '../../../domain/types';

export interface WatchFilters {
  /** Security name or ticker contains. */
  search: string;
  /** Notes contain. */
  notes: string;
  /** Date added range (inclusive); null = open-ended. */
  range: { from: string | null; to: string | null };
  reachedOnly: boolean;
}

/** Defaults (spec §7.3): date added from one month back until today. */
export function defaultWatchFilters(today: string): WatchFilters {
  return { search: '', notes: '', range: { from: addMonths(today, -1), to: today }, reachedOnly: false };
}

type SecInfo = Pick<Security, 'name' | 'ticker' | 'currentPrice'>;

/** Percent move from the current price to the alert price (both in the quote unit); null when unknown. */
export function pctToAlert(alertPrice: number | null, currentPrice: number | null): number | null {
  if (alertPrice === null || currentPrice === null || currentPrice === 0) return null;
  return ((alertPrice - currentPrice) / currentPrice) * 100;
}

/**
 * The direction the alert is checked with. The service always stores one with an alert price; a
 * missing one (e.g. edited in the Data area) counts as ABOVE, the same rule as `watchAlertReached`,
 * so the label, the highlight and the reminders agree.
 */
export function effectiveDirection(item: Pick<WatchItem, 'alertPrice' | 'alertDirection'>, _currentPrice?: number | null): AlertDirection | null {
  if (item.alertPrice === null) return null;
  return item.alertDirection ?? 'ABOVE';
}

const contains = (text: string | null | undefined, q: string) => (text ?? '').toLocaleLowerCase().includes(q);

export function matchesWatchFilters(item: WatchItem, f: WatchFilters, securities: ReadonlyMap<number, SecInfo>): boolean {
  const sec = securities.get(item.securityId);
  const q = f.search.trim().toLocaleLowerCase();
  if (q && !(contains(sec?.name, q) || contains(sec?.ticker, q))) return false;
  const n = f.notes.trim().toLocaleLowerCase();
  if (n && !contains(item.notes, n)) return false;
  const range = resolveRange(f.range);
  if (range.from !== null && item.addedDate < range.from) return false;
  if (range.to !== null && item.addedDate > range.to) return false;
  if (f.reachedOnly && !watchAlertReached(item, sec?.currentPrice ?? null)) return false;
  return true;
}

/**
 * Items passing the filters, newest first (date added, then id). `keepId` (the item just
 * saved) is always included so that a save is visibly in the list (spec §9.6).
 */
export function filterWatchlist(
  items: readonly WatchItem[],
  f: WatchFilters,
  securities: ReadonlyMap<number, SecInfo>,
  keepId: number | null = null,
): WatchItem[] {
  return items
    .filter((w) => w.id === keepId || matchesWatchFilters(w, f, securities))
    .sort((a, b) => b.addedDate.localeCompare(a.addedDate) || b.id - a.id);
}

/** Positive integer id from a query-string value, else null. */
export function idParam(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n > 0 ? n : null;
}

/**
 * The watchlist item saved last by the form. The list keeps it visible until the owner changes
 * a filter (then the filters alone decide again).
 */
let lastSaved: number | null = null;
export function rememberSavedWatchItem(id: number | null): void {
  lastSaved = id;
}
export function savedWatchItem(): number | null {
  return lastSaved;
}
