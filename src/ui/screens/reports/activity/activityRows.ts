// Security Activity Report rows (דוח מניות, spec §9.10 a). Pure, so it is tested without the UI.
//
// Every BUY and SELL (opening positions included) of the accounts in scope, grouped by security.
// Each row carries the running position of its account+security after the action: quantity,
// moving-average cost (the holdings engine's own `applyTrade`, spec §8.2), invested amount and,
// against today's price, the unrealised P/L. SELL rows carry the realised P/L of their FIFO matches
// (spec §8.7, the same `fifoMatch` as report b). Securities only; options have their own P/L
// screen (SPEC_ADDENDUM D.5).
//
// Order: securities by name; inside a security, one block per account (by account name), each
// block chronological. This is deliberate: the running position is per account+security, so
// interleaving accounts by date would make the running quantity jump between accounts.
//
// Date filter: the running figures are always computed from the FULL history of each
// account+security, and only then are rows outside the date range hidden. A range that starts
// mid-history therefore shows the true position after each visible action.
//
// Summary line per security (and the grand totals per currency), for the filtered range:
// - bought, sold, fees and realised P/L are sums of the VISIBLE rows only;
// - the position part (quantity, average, invested, unrealised) is, for EVERY account in scope,
//   that account's position at the range end (after its last trade on or before the to-date,
//   from the full history, whether or not it has a visible row), valued at today's price. With
//   no to-date, or a to-date of today, that is the current holding;
// - a security with an open position at the range end but no visible row still gets a summary
//   line (realised 0), so the default one-month view's unrealised total covers every holding;
// - total P/L = realised + unrealised; its % is over the capital behind it: the FIFO cost of the
//   units sold in the range plus the invested amount held at the range end (spec §20.6: 25.00
//   on cost 80.00 = 31.25 %).
//
// Realised P/L is GROSS (FIFO proceeds − cost, `FifoMatch.profitLoss`), as in spec §20.6 and the
// main P/L of report (b); the action's own commission and other fee are shown in a separate
// "fees" column and are not subtracted. A SELL that no BUY lot covers (incomplete history) has no
// realised P/L for the uncovered units: blank when nothing matched, the matched part otherwise,
// and the row is flagged.
import { sortChrono } from '../../../../domain/chrono';
import { addMonths } from '../../../../domain/dates';
import { fifoMatch } from '../../../../domain/fifo';
import { applyTrade, emptyPosition, type Position } from '../../../../domain/holdings';
import { dec, moneyCurrencyOf, toMoney, ZERO, type Decimal } from '../../../../domain/money';
import type { AccountFilter, Currency, Security, Tx } from '../../../../domain/types';
import { resolveRange, type DateRange } from '../../../components/filters';

export interface ActivityFilters {
  /** The per-screen account filter; its initial value is the global account filter. */
  account: AccountFilter;
  /** Matched against the security's name or ticker. */
  search: string;
  /** May hold the shared "today" marker as an end; always resolve before comparing. */
  range: DateRange;
}

/** Defaults: the global account, no search, one month back until today (spec §7.3). */
export const defaultActivityFilters = (today: string, globalAccount: AccountFilter): ActivityFilters => ({
  account: globalAccount,
  search: '',
  range: { from: addMonths(today, -1), to: today },
});

/**
 * The effective filters: remembered values over the defaults; a remembered account that no
 * longer exists falls back to the global account filter.
 */
export function resolveActivityFilters(
  saved: Partial<ActivityFilters>,
  today: string,
  globalAccount: AccountFilter,
  accountIds: ReadonlySet<number>,
): ActivityFilters {
  const f = { ...defaultActivityFilters(today, globalAccount), ...saved };
  if (f.account !== 'ALL' && !accountIds.has(f.account)) f.account = globalAccount;
  return f;
}

export type SecurityLike = Pick<Security, 'id' | 'name' | 'ticker' | 'currency' | 'currentPrice'>;

interface RowBase<S extends SecurityLike> {
  key: string;
  security: S;
  moneyCurrency: Currency;
  /** Position after the action (action row) or at the range end over all accounts (summary). */
  quantityAfter: Decimal;
  /** Moving-average cost in the quote unit; null when nothing is held. */
  avgCostAfter: Decimal | null;
  /** avg cost × quantity, in money; null when nothing is held. */
  investedAfter: Decimal | null;
  /** (today's price − avg) × quantity, in money; null when nothing is held or there is no price. */
  unrealised: Decimal | null;
  unrealisedPct: Decimal | null;
  /** Fees (commission + other fee), in money. */
  fees: Decimal;
}

export interface ActivityActionRow<T extends Tx, S extends SecurityLike> extends RowBase<S> {
  kind: 'action';
  tx: T;
  /** First visible row of another account inside the same security group (a visual separator). */
  accountBreak: boolean;
  /** quantity × price, in money. */
  amount: Decimal;
  /** SELL only: Σ FIFO profitLoss of this sale; null for a BUY or a sale nothing matched. */
  realised: Decimal | null;
  /** SELL only: Σ FIFO cost of the units this sale consumed. */
  realisedCost: Decimal | null;
  realisedPct: Decimal | null;
  /** SELL only: quantity no BUY lot could cover (incomplete history); zero normally. */
  unmatched: Decimal;
}

export interface ActivitySummaryRow<S extends SecurityLike> extends RowBase<S> {
  kind: 'summary';
  boughtQuantity: Decimal;
  bought: Decimal;
  soldQuantity: Decimal;
  sold: Decimal;
  realised: Decimal;
  realisedCost: Decimal;
  realisedPct: Decimal | null;
  /** realised + unrealised; null when a position is open but the security has no price. */
  totalPl: Decimal | null;
  totalPct: Decimal | null;
}

export type ActivityRow<T extends Tx, S extends SecurityLike> = ActivityActionRow<T, S> | ActivitySummaryRow<S>;

/** Grand total per money currency (different currencies are never added together). */
export interface ActivityCurrencyTotal {
  currency: Currency;
  bought: Decimal;
  sold: Decimal;
  fees: Decimal;
  realised: Decimal;
  /** Sum over the securities that have a price. */
  unrealised: Decimal;
  totalPl: Decimal;
  /** Securities with an open position and no price, left out of unrealised and total. */
  unpricedCount: number;
}

export interface ActivityReport<T extends Tx, S extends SecurityLike> {
  rows: ActivityRow<T, S>[];
  totals: ActivityCurrencyTotal[];
  /** Visible sales with units no BUY lot covers. */
  unmatchedCount: number;
}

const pct = (part: Decimal, base: Decimal): Decimal | null => (base.gt(0) ? part.div(base).times(100) : null);

export function matchesSearch(s: Pick<Security, 'name' | 'ticker'>, search: string): boolean {
  const q = search.trim().toLowerCase();
  return !q || s.name.toLowerCase().includes(q) || s.ticker.toLowerCase().includes(q);
}

const collator = new Intl.Collator(['he', 'en'], { numeric: true, sensitivity: 'base' });

/** Display figures of a position; nothing held → no average, invested or unrealised. */
function positionFigures(pos: Position, security: SecurityLike) {
  const quantity = pos.quantity;
  if (quantity.lte(0)) return { quantityAfter: quantity, avgCostAfter: null, investedAfter: null, unrealised: null, unrealisedPct: null };
  const avgCost = pos.avgCost;
  const investedAfter = toMoney(avgCost.times(quantity), security.currency);
  if (security.currentPrice === null) return { quantityAfter: quantity, avgCostAfter: avgCost, investedAfter, unrealised: null, unrealisedPct: null };
  // Same formulas as My Portfolio (spec §8.3).
  const unrealised = toMoney(quantity.times(security.currentPrice), security.currency).minus(investedAfter);
  const unrealisedPct = avgCost.gt(0) ? dec(security.currentPrice).minus(avgCost).div(avgCost).times(100) : null;
  return { quantityAfter: quantity, avgCostAfter: avgCost, investedAfter, unrealised, unrealisedPct };
}

/**
 * @param scope accounts in the account filter's scope ("All accounts" = active accounts, §8.4).
 * @param today resolves the "today" marker of the date range.
 * @param accountName orders the account blocks inside a security group (default: by id).
 */
export function activityReport<T extends Tx, S extends SecurityLike>(input: {
  transactions: readonly T[];
  securities: ReadonlyMap<number, S>;
  scope: ReadonlySet<number>;
  filters: Pick<ActivityFilters, 'search' | 'range'>;
  today: string;
  accountName?: (id: number) => string | undefined;
}): ActivityReport<T, S> {
  const { securities, scope, filters } = input;
  const range = resolveRange(filters.range, input.today);
  const inRange = (d: string) => (range.from === null || d >= range.from) && (range.to === null || d <= range.to);
  const beforeEnd = (d: string) => range.to === null || d <= range.to;

  // Full history of every account+security in scope (the date range is applied later).
  const trades = input.transactions.filter((tx) => {
    if ((tx.type !== 'BUY' && tx.type !== 'SELL') || tx.securityId === null || !scope.has(tx.accountId)) return false;
    const s = securities.get(tx.securityId);
    return s !== undefined && matchesSearch(s, filters.search);
  });

  // FIFO over the full history; the realised P/L of a SELL is the sum of its matches.
  const fifo = fifoMatch(trades, securities);
  const realisedBySell = new Map<number, { pl: Decimal; cost: Decimal }>();
  for (const m of fifo.matches) {
    const cur = realisedBySell.get(m.sellTxId) ?? { pl: ZERO, cost: ZERO };
    realisedBySell.set(m.sellTxId, { pl: cur.pl.plus(m.profitLoss), cost: cur.cost.plus(m.cost) });
  }
  const unmatchedBySell = new Map(fifo.unmatchedSells.map((u) => [u.txId, u.quantity]));

  // security → account → trades
  const bySecurity = new Map<number, Map<number, T[]>>();
  for (const tx of trades) {
    let accounts = bySecurity.get(tx.securityId!);
    if (!accounts) bySecurity.set(tx.securityId!, (accounts = new Map()));
    let list = accounts.get(tx.accountId);
    if (!list) accounts.set(tx.accountId, (list = []));
    list.push(tx);
  }

  const orderedSecurities = [...bySecurity.keys()]
    .map((id) => securities.get(id)!)
    .sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.ticker, b.ticker) || a.id - b.id);
  const accountOrder = (a: number, b: number) => {
    const an = input.accountName?.(a);
    const bn = input.accountName?.(b);
    return (an !== undefined && bn !== undefined ? collator.compare(an, bn) : 0) || a - b;
  };

  const rows: ActivityRow<T, S>[] = [];
  const totals = new Map<Currency, ActivityCurrencyTotal>();
  let unmatchedCount = 0;

  for (const security of orderedSecurities) {
    const unit = security.currency;
    const moneyCurrency = moneyCurrencyOf(unit);
    const groupRows: ActivityActionRow<T, S>[] = [];
    // Each account's position at the range end, visible rows or not.
    const atEnd: Position[] = [];

    const accounts = bySecurity.get(security.id)!;
    for (const accountId of [...accounts.keys()].sort(accountOrder)) {
      // One pass over the full history with the holdings engine's own step.
      let pos = emptyPosition();
      let endPos = emptyPosition();
      let firstInAccount = true;
      for (const tx of sortChrono(accounts.get(accountId)!)) {
        pos = applyTrade(pos, tx);
        if (beforeEnd(tx.tradeDate)) endPos = pos;
        // Rows outside the date range are hidden only now, after the running figures.
        if (!inRange(tx.tradeDate)) continue;

        const isSell = tx.type === 'SELL';
        const matched = isSell ? realisedBySell.get(tx.id) : undefined;
        const unmatched = isSell ? (unmatchedBySell.get(tx.id) ?? ZERO) : ZERO;
        if (unmatched.gt(0)) unmatchedCount++;
        groupRows.push({
          kind: 'action',
          key: `tx-${tx.id}`,
          tx,
          security,
          moneyCurrency,
          accountBreak: firstInAccount && groupRows.length > 0,
          amount: toMoney(dec(tx.quantity).times(dec(tx.price)), unit),
          fees: dec(tx.commission).plus(tx.otherFee),
          ...positionFigures(pos, security),
          realised: matched?.pl ?? null,
          realisedCost: matched?.cost ?? null,
          realisedPct: matched ? pct(matched.pl, matched.cost) : null,
          unmatched,
        });
        firstInAccount = false;
      }
      atEnd.push(endPos);
    }

    let quantity = ZERO;
    let costInUnit = ZERO; // Σ avg × qty, quote unit
    for (const p of atEnd) {
      if (p.quantity.lte(0)) continue;
      quantity = quantity.plus(p.quantity);
      costInUnit = costInUnit.plus(p.avgCost.times(p.quantity));
    }
    const open = quantity.gt(0);
    if (groupRows.length === 0 && !open) continue;

    // Flows: sums of the visible rows.
    let boughtQuantity = ZERO;
    let bought = ZERO;
    let soldQuantity = ZERO;
    let sold = ZERO;
    let fees = ZERO;
    let realised = ZERO;
    let realisedCost = ZERO;
    for (const r of groupRows) {
      fees = fees.plus(r.fees);
      if (r.tx.type === 'BUY') {
        boughtQuantity = boughtQuantity.plus(dec(r.tx.quantity));
        bought = bought.plus(r.amount);
      } else {
        soldQuantity = soldQuantity.plus(dec(r.tx.quantity));
        sold = sold.plus(r.amount);
        realised = realised.plus(r.realised ?? ZERO);
        realisedCost = realisedCost.plus(r.realisedCost ?? ZERO);
      }
    }
    // Weighted average over the accounts (one account: its own moving average).
    const pos = positionFigures({ quantity, avgCost: open ? costInUnit.div(quantity) : ZERO, firstEntryDate: null }, security);
    const unrealisedOrZero = open ? pos.unrealised : ZERO;
    const totalPl = unrealisedOrZero === null ? null : realised.plus(unrealisedOrZero);
    const totalBase = realisedCost.plus(pos.investedAfter ?? ZERO);

    rows.push(...groupRows, {
      kind: 'summary',
      key: `sum-${security.id}`,
      security,
      moneyCurrency,
      ...pos,
      // Percent of the combined position: unrealised ÷ invested.
      unrealisedPct: pos.unrealised !== null && pos.investedAfter !== null ? pct(pos.unrealised, pos.investedAfter) : null,
      fees,
      boughtQuantity,
      bought,
      soldQuantity,
      sold,
      realised,
      realisedCost,
      realisedPct: pct(realised, realisedCost),
      totalPl,
      totalPct: totalPl === null ? null : pct(totalPl, totalBase),
    });

    const t = totals.get(moneyCurrency) ?? {
      currency: moneyCurrency,
      bought: ZERO,
      sold: ZERO,
      fees: ZERO,
      realised: ZERO,
      unrealised: ZERO,
      totalPl: ZERO,
      unpricedCount: 0,
    };
    totals.set(moneyCurrency, {
      ...t,
      bought: t.bought.plus(bought),
      sold: t.sold.plus(sold),
      fees: t.fees.plus(fees),
      realised: t.realised.plus(realised),
      unrealised: t.unrealised.plus(unrealisedOrZero ?? ZERO),
      totalPl: t.totalPl.plus(totalPl ?? realised),
      unpricedCount: t.unpricedCount + (unrealisedOrZero === null ? 1 : 0),
    });
  }

  const currencyOrder: Currency[] = ['ILS', 'USD'];
  return { rows, totals: currencyOrder.flatMap((c) => (totals.has(c) ? [totals.get(c)!] : [])), unmatchedCount };
}
