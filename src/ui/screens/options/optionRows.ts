// Options screen rows and filters (SPEC_ADDENDUM §D.3): one row per option with its generated
// name, signed total, state and realised P/L; filters by expiry range, underlying, type, side and
// state (default: not expired). Pure, so it is tested without the UI.
import { dec, roundMoney, ZERO, type Decimal } from '../../../domain/money';
import {
  isPastExpiry,
  optionBrokerName,
  optionChangePct,
  optionDailyPl,
  optionDisplayName,
  optionMarketValue,
  optionRealisedPl,
  optionState,
  optionTotal,
  optionUnrealisedPl,
  type OptionState,
} from '../../../domain/options';
import type { OptionPosition, OptionStrategy, Security } from '../../../domain/types';
import { resolveRange, type DateRange } from '../../components/filters';

export type StateFilter = 'ALL' | 'EXPIRED' | 'NOT_EXPIRED';

export interface OptionFilters {
  /** Expiry date range (inclusive); open-ended by default. */
  expiry: DateRange;
  /** Underlying name or ticker contains. */
  underlying: string;
  type: 'ALL' | 'CALL' | 'PUT';
  side: 'ALL' | 'BUY' | 'SELL';
  /** By the expiry date: expired = the expiry date has passed (the option trades on its expiry day). */
  state: StateFilter;
}

/** Defaults: every expiry date, only options whose expiry has not passed (SPEC_ADDENDUM §D.3). */
export function defaultOptionFilters(): OptionFilters {
  return { expiry: { from: null, to: null }, underlying: '', type: 'ALL', side: 'ALL', state: 'NOT_EXPIRED' };
}

type SecurityLike = Pick<Security, 'id' | 'name' | 'ticker'>;

export interface OptionRow {
  option: OptionPosition;
  underlying: SecurityLike | undefined;
  /** `HPE Nov06'26 76 C`. */
  name: string;
  /** quantity × open price × 100: negative for a written option. */
  total: Decimal;
  state: OptionState;
  pastExpiry: boolean;
  /** Null while open. */
  realisedPl: Decimal | null;
  /** Open + close commission. */
  commissions: Decimal;
  strategy: OptionStrategy | undefined;
  /** Broker-style instrument name: `QQQ Jan15'27 600 Put`. */
  brokerName: string;
  // Manual prices (SPEC_ADDENDUM §D.7), open options only; null = no price entered (shown "—").
  /** Last price per share, USD. */
  lastPrice: number | null;
  /** (last − previous) ÷ previous, percent. */
  changePct: Decimal | null;
  /** quantity × last × 100, signed. */
  marketValue: Decimal | null;
  /** quantity × (last − previous) × 100. */
  dailyPl: Decimal | null;
  /** Market value − cost basis (`total`). */
  unrealisedPl: Decimal | null;
}

export function optionRow(
  o: OptionPosition,
  securities: ReadonlyMap<number, SecurityLike>,
  strategies: ReadonlyMap<number, OptionStrategy>,
  today: string,
): OptionRow {
  const underlying = securities.get(o.underlyingSecurityId);
  const pl = optionRealisedPl(o);
  const open = o.closePrice === null;
  const lastPrice = open ? (o.lastPrice ?? null) : null;
  return {
    brokerName: optionBrokerName(underlying?.ticker ?? '?', o.expiryDate, o.strike, o.optionType),
    lastPrice,
    changePct: open ? optionChangePct(o) : null,
    marketValue: open ? optionMarketValue(o) : null,
    dailyPl: optionDailyPl(o),
    unrealisedPl: optionUnrealisedPl(o),
    option: o,
    underlying,
    name: optionDisplayName(underlying?.ticker ?? '?', o.expiryDate, o.strike, o.optionType),
    total: optionTotal(o.quantity, o.openPrice),
    state: optionState(o),
    pastExpiry: isPastExpiry(o, today),
    realisedPl: pl === null ? null : roundMoney(pl),
    commissions: roundMoney(dec(o.openCommission).plus(o.closeCommission)),
    strategy: o.strategyId === null ? undefined : strategies.get(o.strategyId),
  };
}

/** The state shown on screen: an open option whose expiry has passed is marked until it is expired. */
export function displayState(r: Pick<OptionRow, 'state' | 'pastExpiry'>): OptionState | 'OPEN_PAST_EXPIRY' {
  return r.state === 'OPEN' && r.pastExpiry ? 'OPEN_PAST_EXPIRY' : r.state;
}

export function matchesOptionFilters(r: OptionRow, f: OptionFilters, today: string): boolean {
  const o = r.option;
  if (f.type !== 'ALL' && o.optionType !== f.type) return false;
  if (f.side !== 'ALL' && o.side !== f.side) return false;
  if (f.state === 'EXPIRED' && !r.pastExpiry) return false;
  if (f.state === 'NOT_EXPIRED' && r.pastExpiry) return false;
  const q = f.underlying.trim().toLocaleLowerCase();
  if (q) {
    const u = r.underlying;
    if (!u || !(u.name.toLocaleLowerCase().includes(q) || u.ticker.toLocaleLowerCase().includes(q))) return false;
  }
  const range = resolveRange(f.expiry, today);
  if (range.from !== null && o.expiryDate < range.from) return false;
  if (range.to !== null && o.expiryDate > range.to) return false;
  return true;
}

/**
 * Rows of the options in `scope` (the global account filter) that pass the filters. `keepId`
 * (the option just saved) is always included so that a save is visibly in the list.
 */
export function optionRows(input: {
  options: readonly OptionPosition[];
  securities: ReadonlyMap<number, SecurityLike>;
  strategies: ReadonlyMap<number, OptionStrategy>;
  scope: ReadonlySet<number> | null;
  filters: OptionFilters;
  today: string;
  keepId?: number | null;
}): OptionRow[] {
  const { securities, strategies, scope, filters, today, keepId = null } = input;
  const out: OptionRow[] = [];
  for (const o of input.options) {
    if (scope && !scope.has(o.accountId)) continue;
    const row = optionRow(o, securities, strategies, today);
    if (o.id === keepId || matchesOptionFilters(row, filters, today)) out.push(row);
  }
  return out;
}

export interface OptionTotals {
  /** Sum of the signed totals. */
  premium: Decimal;
  /** Sum of the realised P/L of the closed options. */
  realisedPl: Decimal;
  commissions: Decimal;
  /** Number of closed options in the realised sum. */
  closedCount: number;
  /** Sums over the open options that have a price (null when none has one). */
  marketValue: Decimal | null;
  dailyPl: Decimal | null;
  unrealisedPl: Decimal | null;
}

const addOrNull = (sum: Decimal | null, v: Decimal | null): Decimal | null => (v === null ? sum : (sum ?? ZERO).plus(v));

/** Totals over all filtered rows (not just the page), in USD. */
export function optionTotals(rows: readonly OptionRow[]): OptionTotals {
  let premium = ZERO;
  let realisedPl = ZERO;
  let commissions = ZERO;
  let closedCount = 0;
  let marketValue: Decimal | null = null;
  let dailyPl: Decimal | null = null;
  let unrealisedPl: Decimal | null = null;
  for (const r of rows) {
    premium = premium.plus(r.total);
    commissions = commissions.plus(r.commissions);
    if (r.realisedPl !== null) {
      realisedPl = realisedPl.plus(r.realisedPl);
      closedCount++;
    }
    marketValue = addOrNull(marketValue, r.marketValue);
    dailyPl = addOrNull(dailyPl, r.dailyPl);
    unrealisedPl = addOrNull(unrealisedPl, r.unrealisedPl);
  }
  const round = (d: Decimal | null) => (d === null ? null : roundMoney(d));
  return {
    premium: roundMoney(premium),
    realisedPl: roundMoney(realisedPl),
    commissions: roundMoney(commissions),
    closedCount,
    marketValue: round(marketValue),
    dailyPl: round(dailyPl),
    unrealisedPl: round(unrealisedPl),
  };
}

export interface StrategyRow {
  strategy: OptionStrategy;
  optionCount: number;
  openCount: number;
  totals: OptionTotals;
}

/** One row per strategy with its options' counts and totals (every account: a strategy may span accounts). */
export function strategyRows(
  strategies: readonly OptionStrategy[],
  options: readonly OptionPosition[],
  securities: ReadonlyMap<number, SecurityLike>,
  today: string,
): StrategyRow[] {
  const byStrategy = new Map<number, OptionRow[]>();
  const strategyMap = new Map(strategies.map((s) => [s.id, s]));
  for (const o of options) {
    if (o.strategyId === null) continue;
    const list = byStrategy.get(o.strategyId) ?? [];
    list.push(optionRow(o, securities, strategyMap, today));
    byStrategy.set(o.strategyId, list);
  }
  return strategies.map((strategy) => {
    const rows = byStrategy.get(strategy.id) ?? [];
    return {
      strategy,
      optionCount: rows.length,
      openCount: rows.filter((r) => r.state === 'OPEN').length,
      totals: optionTotals(rows),
    };
  });
}

/** Positive integer id from a route or query-string value, else null. */
export function idParam(value: string | null | undefined): number | null {
  if (value === null || value === undefined || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n > 0 ? n : null;
}

/** The option saved last by the form; the list keeps it visible until a filter changes. */
let lastSaved: number | null = null;
export function rememberSavedOption(id: number | null): void {
  lastSaved = id;
}
export function savedOption(): number | null {
  return lastSaved;
}
