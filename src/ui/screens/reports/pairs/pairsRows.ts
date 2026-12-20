// Buy–Sell Pairs report (spec §9.10 b, §8.7): every buy lot with the sells FIFO matched to it,
// its open remainder, sells that found no lot, a subtotal per account+security and grand totals
// per currency (and converted when a rate is known). Pure, so it is tested without the UI.
//
// Date filter semantics (the spec is silent; owner may revise):
// - a realised pair (one sell matched to one lot) is shown when its SELL date is in range: the
//   report answers "what did I realise in this period", and its totals then agree with report (a);
// - an open remainder is shown when its BUY date is on or before the to-date, with the quantity
//   that was still open at the end of the period (today's remainder plus whatever later sells,
//   after the to-date, consumed) — FIFO consumes in date order, so this is exact;
// - a sell without a matching lot is shown when its sell date is in range;
// - a buy line is shown only when at least one of its pairs or its open remainder is shown.
// - the status filter then drops the open remainders ("closed") or everything else ("open").
// FIFO always runs over the full history; the filters only choose what is shown.
// Short sales (SPEC_ADDENDUM §N) are blocks too, the other way round: the block is the short sale,
// the purchases that closed it are under it, and its date rules follow the closing purchase.
import { sortChrono } from '../../../../domain/chrono';
import { closingDate, fifoMatch, openingAmount, type FifoMatch } from '../../../../domain/fifo';
import { pairTotal } from '../../../../domain/fx';
import { dec, moneyCurrencyOf, toMoney, ZERO, type Decimal } from '../../../../domain/money';
import type { Currency, Security, Tx } from '../../../../domain/types';
import { resolveRange } from '../../../components/filters';

export type GroupOrder = 'account' | 'security';
/** closed = without the units still held; open = only them (owner, 2026-12-14). */
export const PAIRS_STATUSES = ['all', 'closed', 'open'] as const;
export type PairsStatus = (typeof PAIRS_STATUSES)[number];

export interface PairsFilters {
  /** Securities picked; empty = all. */
  securityIds: number[];
  /** Matched against ticker or name. */
  ticker: string;
  from: string | null;
  to: string | null;
  /** Default: account, security, date (spec). */
  order: GroupOrder;
  status: PairsStatus;
}

export const defaultPairsFilters = (range: { from: string | null; to: string | null }): PairsFilters => ({
  securityIds: [],
  ticker: '',
  from: range.from,
  to: range.to,
  order: 'account',
  status: 'all',
});

type SecurityLike = Pick<Security, 'id' | 'name' | 'ticker' | 'currency' | 'currentPrice'>;
type AccountLike = { id: number; name: string; isActive: boolean };

export interface PairsTotals {
  /** Matched (sold) quantity. */
  quantity: Decimal;
  cost: Decimal;
  proceeds: Decimal;
  /** Realised: proceeds − cost. */
  profitLoss: Decimal;
  buyFees: Decimal;
  sellFees: Decimal;
  /** Open remainders: units, cost, buy fees, value and P/L at the current price. */
  openQuantity: Decimal;
  openCost: Decimal;
  openBuyFees: Decimal;
  /** What everything with a P/L was opened with (cost; proceeds of a short sale): the base of the P/L %. */
  opened: Decimal;
  /** Opening amount of the open units without a current price. */
  unpricedOpen: Decimal;
  marketValue: Decimal;
  unrealised: Decimal;
}

export const zeroTotals = (): PairsTotals => ({
  quantity: ZERO,
  cost: ZERO,
  proceeds: ZERO,
  profitLoss: ZERO,
  buyFees: ZERO,
  sellFees: ZERO,
  openQuantity: ZERO,
  openCost: ZERO,
  openBuyFees: ZERO,
  opened: ZERO,
  unpricedOpen: ZERO,
  marketValue: ZERO,
  unrealised: ZERO,
});

/** The one P/L of a total: realised for units sold, unrealised for units still held. */
export const totalsPl = (t: Pick<PairsTotals, 'profitLoss' | 'unrealised'>): Decimal => t.profitLoss.plus(t.unrealised);

/** That P/L ÷ the amount it was made on × 100; null when there is none. */
export const totalsPct = (t: PairsTotals): Decimal | null => (t.opened.gt(0) ? totalsPl(t).div(t.opened).times(100) : null);

export interface OpenRemainder {
  quantity: Decimal;
  /** Opening amount: cost, or the proceeds of a short sale. */
  cost: Decimal;
  /** Fees of the opening trade. */
  buyFees: Decimal;
  /** Current price (quote unit) or null when the security has none. */
  currentPrice: number | null;
  marketValue: Decimal | null;
  unrealised: Decimal | null;
  unrealisedPct: Decimal | null;
}

/** One opening trade with what closed it: a purchase and its sales, or (short) a sale and its purchases. */
export interface PairBlock {
  key: string;
  /** The opening trade is a short sale; the buy… fields below are that sale's. */
  short: boolean;
  accountId: number;
  buyTxId: number;
  buyDate: string;
  /** Quote unit. */
  buyPrice: number;
  /** The whole lot as bought. */
  buyQuantity: Decimal;
  /** Whole lot cost, money. */
  buyCost: Decimal;
  isOpening: boolean;
  sells: FifoMatch[];
  open: OpenRemainder | null;
}

export interface UnmatchedSell {
  txId: number;
  accountId: number;
  date: string;
  price: number;
  quantity: Decimal;
  proceeds: Decimal;
}

export interface PairsGroup<S extends SecurityLike> {
  key: string;
  accountId: number;
  security: S;
  moneyCurrency: Currency;
  blocks: PairBlock[];
  unmatched: UnmatchedSell[];
  subtotal: PairsTotals;
}

export interface ConvertedTotals {
  currency: Currency;
  totals: PairsTotals;
}

export interface SecurityTotal {
  /** Number of account groups of this security (a combined subtotal is shown when > 1). */
  count: number;
  /** Key of the security's last group in the report order: the combined subtotal follows it. */
  lastGroupKey: string;
  moneyCurrency: Currency;
  totals: PairsTotals;
}

export interface PairsReport<S extends SecurityLike> {
  order: GroupOrder;
  groups: PairsGroup<S>[];
  /**
   * With the security-first order: per security, the sum of its account groups (one money
   * currency per security, so nothing is mixed). Empty with the account-first order.
   */
  securityTotals: Map<number, SecurityTotal>;
  /** Per money currency, only currencies that occur. */
  byCurrency: ConvertedTotals[];
  /** Everything in ILS and in USD at the current rate; empty when no rate is known. */
  converted: ConvertedTotals[];
}

const inRange = (d: string, from: string | null, to: string | null) => (from === null || d >= from) && (to === null || d <= to);

const collator = new Intl.Collator(['he', 'en'], { numeric: true, sensitivity: 'base' });

function addMatch(t: PairsTotals, m: FifoMatch): PairsTotals {
  return {
    ...t,
    quantity: t.quantity.plus(m.quantity),
    cost: t.cost.plus(m.cost),
    proceeds: t.proceeds.plus(m.proceeds),
    profitLoss: t.profitLoss.plus(m.profitLoss),
    buyFees: t.buyFees.plus(m.buyFees),
    sellFees: t.sellFees.plus(m.sellFees),
    opened: t.opened.plus(openingAmount(m)),
  };
}

/** Columns stay buy total and sell total: an open short was sold for its proceeds and is bought at today's value. */
function addOpen(t: PairsTotals, o: OpenRemainder, short: boolean): PairsTotals {
  const value = o.marketValue ?? ZERO;
  const priced = o.marketValue !== null;
  return {
    ...t,
    openQuantity: t.openQuantity.plus(o.quantity),
    openCost: t.openCost.plus(short ? value : o.cost),
    openBuyFees: t.openBuyFees.plus(o.buyFees),
    opened: t.opened.plus(priced ? o.cost : ZERO),
    unpricedOpen: t.unpricedOpen.plus(priced ? ZERO : o.cost),
    marketValue: t.marketValue.plus(short ? o.cost : value),
    unrealised: t.unrealised.plus(o.unrealised ?? ZERO),
  };
}

export function sumTotals(a: PairsTotals, b: PairsTotals): PairsTotals {
  const out = zeroTotals();
  for (const k of Object.keys(out) as (keyof PairsTotals)[]) out[k] = a[k].plus(b[k]);
  return out;
}

function mapTotals(t: PairsTotals, f: (d: Decimal) => Decimal): PairsTotals {
  const out = zeroTotals();
  for (const k of Object.keys(out) as (keyof PairsTotals)[]) out[k] = f(t[k]);
  return out;
}

export function pairsReport<S extends SecurityLike>(input: {
  transactions: readonly Tx[];
  securities: ReadonlyMap<number, S>;
  accounts: ReadonlyMap<number, AccountLike>;
  scope: ReadonlySet<number>;
  filters: PairsFilters;
  /** ILS per USD; null when unknown (grand total per currency only). */
  rate: Decimal | number | null;
  /** Today in Israel, for a saved "today" marker; defaults to the real today. */
  today?: string;
}): PairsReport<S> {
  const { securities, accounts, scope, filters, rate } = input;
  // A saved security that no longer exists is ignored .
  const picked = new Set(filters.securityIds.filter((id) => securities.has(id)));
  const q = filters.ticker.trim().toLowerCase();
  const securityOk = (id: number | null): boolean => {
    if (id === null) return false;
    const s = securities.get(id);
    if (!s) return false;
    if (picked.size > 0 && !picked.has(id)) return false;
    return !q || s.ticker.toLowerCase().includes(q) || s.name.toLowerCase().includes(q);
  };

  // FIFO groups per account+security, so restricting to whole groups never changes a match.
  const trades = input.transactions.filter((tx) => (tx.type === 'BUY' || tx.type === 'SELL') && scope.has(tx.accountId) && securityOk(tx.securityId));
  const txById = new Map(trades.map((tx) => [tx.id, tx]));
  const fifo = fifoMatch(trades, securities);
  // The end may be stored as the "today" marker so a saved range keeps ending today.
  const { from, to } = resolveRange({ from: filters.from, to: filters.to }, input.today);

  const groups = new Map<string, PairsGroup<S>>();
  const groupOf = (accountId: number, securityId: number): PairsGroup<S> => {
    const key = `${accountId}:${securityId}`;
    let g = groups.get(key);
    if (!g) {
      const security = securities.get(securityId)!;
      g = { key, accountId, security, moneyCurrency: moneyCurrencyOf(security.currency), blocks: [], unmatched: [], subtotal: zeroTotals() };
      groups.set(key, g);
    }
    return g;
  };

  // One block per BUY and per short sale, in chronological order.
  const shortSales = new Set([...fifo.openShorts.map((s) => s.sellTxId), ...fifo.matches.filter((m) => m.short).map((m) => m.sellTxId)]);
  const blocks = new Map<number, PairBlock>();
  for (const tx of sortChrono(trades.filter((t) => t.type === 'BUY' || shortSales.has(t.id)))) {
    const unit = securities.get(tx.securityId!)!.currency;
    blocks.set(tx.id, {
      key: `b${tx.id}`,
      short: tx.type === 'SELL',
      accountId: tx.accountId,
      buyTxId: tx.id,
      buyDate: tx.tradeDate,
      buyPrice: tx.price ?? 0,
      buyQuantity: dec(tx.quantity),
      buyCost: toMoney(dec(tx.quantity).times(dec(tx.price)), unit),
      isOpening: tx.isOpening,
      sells: [],
      open: null,
    });
  }

  // Quantity of each lot consumed by sells after the to-date: still open at the end of the period.
  const laterSold = new Map<number, Decimal>();
  const showSold = filters.status !== 'open';
  const showOpen = filters.status !== 'closed';
  for (const m of fifo.matches) {
    const opening = m.short ? m.sellTxId : m.buyTxId;
    const closed = closingDate(m);
    if (inRange(closed, from, to)) {
      if (showSold) blocks.get(opening)!.sells.push(m);
    } else if (to !== null && closed > to) laterSold.set(opening, (laterSold.get(opening) ?? ZERO).plus(m.quantity));
  }
  const remainingNow = new Map([...fifo.openLots.map((l) => [l.buyTxId, l.remaining] as const), ...fifo.openShorts.map((s) => [s.sellTxId, s.remaining] as const)]);

  for (const block of blocks.values()) {
    if (!showOpen || (to !== null && block.buyDate > to)) continue;
    const qty = (remainingNow.get(block.buyTxId) ?? ZERO).plus(laterSold.get(block.buyTxId) ?? ZERO);
    if (qty.lte(0)) continue;
    const tx = txById.get(block.buyTxId)!;
    const s = securities.get(tx.securityId!)!;
    const unit = s.currency;
    const cost = toMoney(qty.times(dec(tx.price)), unit);
    const marketValue = s.currentPrice === null ? null : toMoney(qty.times(dec(s.currentPrice)), unit);
    const unrealised = marketValue === null ? null : block.short ? cost.minus(marketValue) : marketValue.minus(cost);
    block.open = {
      quantity: qty,
      cost,
      buyFees: dec(tx.commission).plus(tx.otherFee).times(qty).div(dec(tx.quantity)),
      currentPrice: s.currentPrice,
      marketValue,
      unrealised,
      unrealisedPct: unrealised !== null && cost.gt(0) ? unrealised.div(cost).times(100) : null,
    };
  }

  for (const block of blocks.values()) {
    if (block.sells.length === 0 && !block.open) continue;
    const tx = txById.get(block.buyTxId)!;
    const g = groupOf(tx.accountId, tx.securityId!);
    g.blocks.push(block);
    for (const m of block.sells) g.subtotal = addMatch(g.subtotal, m);
    if (block.open) g.subtotal = addOpen(g.subtotal, block.open, block.short);
  }

  for (const u of fifo.unmatchedSells) {
    const tx = txById.get(u.txId)!;
    if (!showSold || !inRange(tx.tradeDate, from, to)) continue;
    const unit = securities.get(tx.securityId!)!.currency;
    groupOf(tx.accountId, tx.securityId!).unmatched.push({
      txId: tx.id,
      accountId: tx.accountId,
      date: tx.tradeDate,
      price: tx.price ?? 0,
      quantity: u.quantity,
      proceeds: toMoney(u.quantity.times(dec(tx.price)), unit),
    });
  }

  const accountName = (id: number) => accounts.get(id)?.name ?? '';
  const bySecurity = (a: PairsGroup<S>, b: PairsGroup<S>) =>
    collator.compare(a.security.name, b.security.name) || collator.compare(a.security.ticker, b.security.ticker) || a.security.id - b.security.id;
  const byAccount = (a: PairsGroup<S>, b: PairsGroup<S>) => collator.compare(accountName(a.accountId), accountName(b.accountId)) || a.accountId - b.accountId;
  const list = [...groups.values()].sort((a, b) =>
    filters.order === 'security' ? bySecurity(a, b) || byAccount(a, b) : byAccount(a, b) || bySecurity(a, b),
  );

  const perCurrency: Partial<Record<Currency, PairsTotals>> = {};
  for (const g of list) perCurrency[g.moneyCurrency] = sumTotals(perCurrency[g.moneyCurrency] ?? zeroTotals(), g.subtotal);
  const byCurrency = (['ILS', 'USD'] as const).filter((c) => perCurrency[c]).map((c) => ({ currency: c, totals: perCurrency[c]! }));

  const converted: ConvertedTotals[] = [];
  if (rate !== null && byCurrency.length > 0) {
    const ils = perCurrency.ILS ?? zeroTotals();
    const usd = perCurrency.USD ?? zeroTotals();
    for (const c of ['ILS', 'USD'] as const) {
      const out = zeroTotals();
      for (const k of Object.keys(out) as (keyof PairsTotals)[]) {
        // Quantities are units, not money: they are never converted (nor shown on these lines).
        if (k !== 'quantity' && k !== 'openQuantity') out[k] = pairTotal({ ILS: ils[k], USD: usd[k] }, c, rate);
      }
      converted.push({ currency: c, totals: out });
    }
  }

  const securityTotals = new Map<number, SecurityTotal>();
  if (filters.order === 'security') {
    for (const g of list) {
      const cur = securityTotals.get(g.security.id);
      securityTotals.set(g.security.id, {
        count: (cur?.count ?? 0) + 1,
        lastGroupKey: g.key,
        moneyCurrency: g.moneyCurrency,
        totals: cur ? sumTotals(cur.totals, g.subtotal) : g.subtotal,
      });
    }
  }

  return { order: filters.order, groups: list, securityTotals, byCurrency, converted };
}

/** Rounds every field to 2 dp (for display checks and export). */
export const roundTotals = (t: PairsTotals): PairsTotals => mapTotals(t, (d) => d.toDecimalPlaces(2));

// ---------------------------------------------------------------------------------------------
// Columns: the on-screen order is the owner's (drag and drop, persisted); the export follows it.

// Account, security and currency are in the group's heading (and the money signs), so on screen they
// have no column; the export starts with them.

export const PAIRS_COLUMNS = ['kind', 'date', 'quantity', 'price', 'buyTotal', 'sellTotal', 'fees', 'profitLoss', 'profitLossPct'] as const;
export type PairsColumnId = (typeof PAIRS_COLUMNS)[number];
export const PAIRS_EXPORT_ONLY = ['account', 'security', 'currency'] as const;
export type PairsExportColumnId = PairsColumnId | (typeof PAIRS_EXPORT_ONLY)[number];

/**
 * A stored order made valid: unknown ids dropped, duplicates removed, missing ids appended. An
 * order stored before the columns were merged (it has "cost") is dropped as a whole.
 */
export function normaliseColumnOrder(saved: unknown): PairsColumnId[] {
  const known = new Set<string>(PAIRS_COLUMNS);
  const out: PairsColumnId[] = [];
  if (Array.isArray(saved) && !saved.includes('cost'))
    for (const id of saved) if (typeof id === 'string' && known.has(id) && !out.includes(id as PairsColumnId)) out.push(id as PairsColumnId);
  for (const id of PAIRS_COLUMNS) if (!out.includes(id)) out.push(id);
  return out;
}

/** Moves `active` to the place of `over` (as a drop does). */
export function moveColumn(order: readonly PairsColumnId[], active: PairsColumnId, over: PairsColumnId): PairsColumnId[] {
  const from = order.indexOf(active);
  const to = order.indexOf(over);
  if (from < 0 || to < 0 || from === to) return [...order];
  const next = [...order];
  next.splice(from, 1);
  next.splice(to, 0, active);
  return next;
}

// ---------------------------------------------------------------------------------------------
// Flat lines: one list in display order, shared by the table and the Excel export.

// Every column adds up to the subtotal (owner, 2026-12-14): the buy line holds the total and the
// fees of buying the units shown under it; a sale holds its proceeds and fees, an open remainder
// its current value; and each of those has one P/L, realised when sold and unrealised when open.
// P/L = sell total − buy total, before fees. A sale without a buy is listed but not summed.
// A short sale is the mirror image: 'short' holds the proceeds, each 'cover' the purchase that closed
// it and 'openShort' today's value of what is still to be bought.
export type LineKind = 'buy' | 'sell' | 'open' | 'short' | 'cover' | 'openShort' | 'unmatched' | 'subtotal' | 'securityTotal' | 'total' | 'converted';

export interface PairsLine {
  kind: LineKind;
  /** Group key (account+security); null for grand totals. */
  groupKey: string | null;
  /** Block index within the report (for alternating shading); null outside blocks. */
  blockIndex: number | null;
  accountId: number | null;
  securityId: number | null;
  date: string | null;
  quantity: Decimal | null;
  /** Buy line: the whole lot, when part of it is not shown (sold outside the dates, or filtered out). */
  lotQuantity?: Decimal;
  /** Quote-unit price with its unit, shown in money. */
  price: number | null;
  /** Closing or current price against the opening price: 1 better (above; below for a short sale), −1 worse, 0 equal; null when not comparable. */
  priceVsBuy: -1 | 0 | 1 | null;
  currency: Currency | null;
  buyTotal: Decimal | null;
  /** Proceeds of a sale; current value of open units. */
  sellTotal: Decimal | null;
  fees: Decimal | null;
  profitLoss: Decimal | null;
  profitLossPct: Decimal | null;
  /** Totals: some open units have no current price, so their value is missing from sellTotal and the P/L. */
  unpriced?: boolean;
  /** Opening-balance buy (history before the app). */
  isOpening?: boolean;
  /** Under a buy line (sell, open): Excel outline level 1. */
  nested?: boolean;
}

const blank = (kind: LineKind): PairsLine => ({
  kind,
  groupKey: null,
  blockIndex: null,
  accountId: null,
  securityId: null,
  date: null,
  quantity: null,
  price: null,
  priceVsBuy: null,
  currency: null,
  buyTotal: null,
  sellTotal: null,
  fees: null,
  profitLoss: null,
  profitLossPct: null,
});

function totalsLine(kind: LineKind, currency: Currency, t: PairsTotals): PairsLine {
  return {
    ...blank(kind),
    currency,
    // Units bought and shown; summed only within one security.
    quantity: kind === 'subtotal' || kind === 'securityTotal' ? t.quantity.plus(t.openQuantity) : null,
    buyTotal: t.cost.plus(t.openCost),
    sellTotal: t.proceeds.plus(t.marketValue),
    fees: t.buyFees.plus(t.sellFees).plus(t.openBuyFees),
    profitLoss: totalsPl(t),
    profitLossPct: totalsPct(t),
    unpriced: t.unpricedOpen.gt(0),
  };
}

/** The report as lines: per group its blocks (buy, sells, open), unmatched sells, subtotal; then totals. */
export function pairsLines<S extends SecurityLike>(report: PairsReport<S>): PairsLine[] {
  const out: PairsLine[] = [];
  let blockIndex = 0;
  for (const g of report.groups) {
    const base = { groupKey: g.key, accountId: g.accountId, securityId: g.security.id, currency: g.moneyCurrency };
    for (const b of g.blocks) {
      const bi = blockIndex++;
      const sumOf = (f: (m: FifoMatch) => Decimal, open: Decimal | undefined) => b.sells.reduce((a, m) => a.plus(f(m)), open ?? ZERO);
      const shown = sumOf((m) => m.quantity, b.open?.quantity);
      const versusBuy = (price: number | null) => (price === null ? null : (Math.sign(b.short ? b.buyPrice - price : price - b.buyPrice) as -1 | 0 | 1));
      const opened = sumOf(openingAmount, b.open?.cost);
      out.push({
        ...blank(b.short ? 'short' : 'buy'),
        ...base,
        blockIndex: bi,
        date: b.buyDate,
        quantity: shown,
        lotQuantity: shown.lt(b.buyQuantity) ? b.buyQuantity : undefined,
        price: b.buyPrice,
        [b.short ? 'sellTotal' : 'buyTotal']: opened,
        fees: sumOf((m) => (b.short ? m.sellFees : m.buyFees), b.open?.buyFees),
        isOpening: b.isOpening,
      });
      for (const m of b.sells)
        out.push({
          ...blank(b.short ? 'cover' : 'sell'),
          ...base,
          nested: true,
          blockIndex: bi,
          date: closingDate(m),
          quantity: m.quantity,
          price: b.short ? m.buyPrice : m.sellPrice,
          priceVsBuy: versusBuy(b.short ? m.buyPrice : m.sellPrice),
          [b.short ? 'buyTotal' : 'sellTotal']: b.short ? m.cost : m.proceeds,
          fees: b.short ? m.buyFees : m.sellFees,
          profitLoss: m.profitLoss,
          profitLossPct: m.profitLossPct,
        });
      if (b.open)
        out.push({
          ...blank(b.short ? 'openShort' : 'open'),
          ...base,
          nested: true,
          blockIndex: bi,
          quantity: b.open.quantity,
          // The current price: open units are valued at it (§8.7).
          price: b.open.currentPrice,
          priceVsBuy: versusBuy(b.open.currentPrice),
          [b.short ? 'buyTotal' : 'sellTotal']: b.open.marketValue,
          profitLoss: b.open.unrealised,
          profitLossPct: b.open.unrealisedPct,
        });
    }
    for (const u of g.unmatched)
      out.push({ ...blank('unmatched'), ...base, date: u.date, quantity: u.quantity, price: u.price, sellTotal: u.proceeds });
    out.push({ ...totalsLine('subtotal', g.moneyCurrency, g.subtotal), groupKey: g.key, accountId: g.accountId, securityId: g.security.id });
    // Security-first order: the security's combined subtotal after its last account group.
    const st = report.securityTotals.get(g.security.id);
    if (st && st.count > 1 && st.lastGroupKey === g.key)
      out.push({ ...totalsLine('securityTotal', st.moneyCurrency, st.totals), groupKey: g.key, securityId: g.security.id });
  }
  for (const c of report.byCurrency) out.push(totalsLine('total', c.currency, c.totals));
  for (const c of report.converted) out.push(totalsLine('converted', c.currency, c.totals));
  return out;
}
