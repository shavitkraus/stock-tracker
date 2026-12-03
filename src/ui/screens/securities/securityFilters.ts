// Search and filters of Securities Management (spec §9.8). Remembered in `ui.filters.securities`.
import type { SecurityRow } from '../../../services/appData';

export interface SecurityFilters {
  search: string;
  exchange: string; // 'ALL' or an exchange code
  type: string; // 'ALL' or a security type
  currency: string; // 'ALL' or a quote unit
  held: 'ALL' | 'HELD' | 'NOT_HELD';
  failedOnly: boolean;
}

export const EMPTY_SECURITY_FILTERS: SecurityFilters = {
  search: '',
  exchange: 'ALL',
  type: 'ALL',
  currency: 'ALL',
  held: 'ALL',
  failedOnly: false,
};

/** Name OR ticker contains the text, case-insensitive. */
export function matchesSearch(s: Pick<SecurityRow, 'name' | 'ticker'>, text: string): boolean {
  const q = text.trim().toLocaleLowerCase();
  if (!q) return true;
  return s.name.toLocaleLowerCase().includes(q) || s.ticker.toLocaleLowerCase().includes(q);
}

export function filterSecurities(rows: readonly SecurityRow[], f: SecurityFilters, heldIds: ReadonlySet<number>): SecurityRow[] {
  return rows.filter(
    (s) =>
      matchesSearch(s, f.search) &&
      (f.exchange === 'ALL' || s.exchange === f.exchange) &&
      (f.type === 'ALL' || s.securityType === f.type) &&
      (f.currency === 'ALL' || s.currency === f.currency) &&
      (f.held === 'ALL' || (f.held === 'HELD') === heldIds.has(s.id)) &&
      (!f.failedOnly || s.priceStatus === 'FAILED'),
  );
}
