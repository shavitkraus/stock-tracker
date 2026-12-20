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
import { closingTxId, fifoMatch, openingAmount } from '../../../../domain/fifo';
import { applyTrade, emptyPosition, isOpenPosition, type Position } from '../../../../domain/holdings';
import { dec, moneyCurrencyOf, toMoney, ZERO, type Decimal } from '../../../../domain/money';
import type { AccountFilter, Currency, Security, Tx } from '../../../../domain/types';
import { resolveRange, type DateRange } from '../../../components/filters';

export interface ActivityFilters {
  /** Always the global account filter (the one picker in the top bar). */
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
 * The effective filters: remembered values over the defaults. An account remembered by an older
 * version (when this screen had its own picker) is ignored.
 */
export function resolveActivityFilters(
  saved: Partial<ActivityFilters>,
  today: string,
  globalAccount: AccountFilter,
): ActivityFilters {
  return { ...defaultActivityFilters(today, globalAccount), ...saved, account: globalAccount };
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
  /** Σ FIFO profitLoss this action realised: a sale, or a purchase that closed a short sale; else null. */
  realised: Decimal | null;
  /** What those units were opened with: their FIFO cost; for a short sale, its proceeds. */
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

/**
 * Display figures of a position, or of several accounts' positions together; nothing held → no
 * average, invested or unrealised. A short position has a negative quantity and invested amount.
 */
function positionFigures(positions: readonly Position[], security: SecurityLike) {
  const open = positions.filter(isOpenPosition);
  const quantityAfter = open.reduce((sum, p) => sum.plus(p.quantity), ZERO);
  if (open.length === 0) return { quantityAfter, avgCostAfter: null, investedAfter: null, unrealised: null, unrealisedPct: null, base: ZERO };
  const inUnit = (p: Position) => p.avgCost.times(p.quantity);
  const costInUnit = open.reduce((sum, p) => sum.plus(inUnit(p)), ZERO);
  // Long in one account and short in another have no common average.
  const oneWay = open.every((p) => p.quantity.isNegative() === open[0]!.quantity.isNegative());
  const avgCostAfter = oneWay ? costInUnit.div(quantityAfter) : null;
  const investedAfter = toMoney(costInUnit, security.currency);
  const base = toMoney(open.reduce((sum, p) => (p.quantity.isNegative() ? sum.minus(inUnit(p)) : sum.plus(inUnit(p))), ZERO), security.currency);
  if (security.currentPrice === null) return { quantityAfter, avgCostAfter, investedAfter, unrealised: null, unrealisedPct: null, base };
  // Same formulas as My Portfolio (spec §8.3).
  const unrealised = toMoney(quantityAfter.times(security.currentPrice), security.currency).minus(investedAfter);
  return { quantityAfter, avgCostAfter, investedAfter, unrealised, unrealisedPct: pct(unrealised, base), base };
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

  // FIFO over the full history; the realised P/L of an action is the sum of the matches it closed.
  const fifo = fifoMatch(trades, securities);
  const realisedBy = new Map<number, { pl: Decimal; cost: Decimal }>();
  for (const m of fifo.matches) {
    const cur = realisedBy.get(closingTxId(m)) ?? { pl: ZERO, cost: ZERO };
    realisedBy.set(closingTxId(m), { pl: cur.pl.plus(m.profitLoss), cost: cur.cost.plus(openingAmount(m)) });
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

        const matched = realisedBy.get(tx.id);
        const unmatched = unmatchedBySell.get(tx.id) ?? ZERO;
        const { base: _base, ...figures } = positionFigures([pos], security);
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
          ...figures,
          quantityAfter: pos.quantity,
          realised: matched?.pl ?? null,
          realisedCost: matched?.cost ?? null,
          realisedPct: matched ? pct(matched.pl, matched.cost) : null,
          unmatched,
        });
        firstInAccount = false;
      }
      atEnd.push(endPos);
    }

    const open = atEnd.some(isOpenPosition);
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
      }
      realised = realised.plus(r.realised ?? ZERO);
      realisedCost = realisedCost.plus(r.realisedCost ?? ZERO);
    }
    // Weighted average over the accounts (one account: its own moving average).
    const { base: openBase, ...pos } = positionFigures(atEnd, security);
    const unrealisedOrZero = open ? pos.unrealised : ZERO;
    const totalPl = unrealisedOrZero === null ? null : realised.plus(unrealisedOrZero);
    const totalBase = realisedCost.plus(openBase);

    rows.push(...groupRows, {
      kind: 'summary',
      key: `sum-${security.id}`,
      security,
      moneyCurrency,
      ...pos,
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
