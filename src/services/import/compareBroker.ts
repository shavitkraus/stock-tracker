// Comparison of a broker statement with the transactions in the system (SPEC_ADDENDUM §O). It only
// reads: every movement of the file is paired with at most one transaction of the account, and the
// result lists what matches, what differs (and in what), and what is on one side only.
import { addDays } from '../../domain/dates';
import { isProbableDuplicate } from '../../domain/duplicates';
import { dec, ZERO } from '../../domain/money';
import type { Currency, Tx, TxType } from '../../domain/types';
import type { TxRecord } from '../../db/repositories/rows';
import { asTx, readBrokerRows, withLinks, type BrokerFile, type BrokerLinks, type BrokerPlanContext } from './brokerCsv';

export type CompareStatus = 'match' | 'different' | 'onlyFile' | 'onlySystem';
export const COMPARE_FIELDS = ['date', 'quantity', 'price', 'commission', 'amount'] as const;
export type CompareField = (typeof COMPARE_FIELDS)[number];

/** One side of a line. Trades have a quantity and a price; the others an amount. */
export interface CompareSide {
  date: string;
  securityId: number | null;
  quantity: number | null;
  price: number | null;
  /** Commission and other fee. */
  commission: number;
  amount: number | null;
  currency: Currency | null;
}

export interface CompareLine {
  /** Stable between loads of the same file, so an ignored line stays ignored. */
  key: string;
  status: CompareStatus;
  /** Null for a file row that could not be read as a transaction. */
  type: TxType | null;
  /** As the file writes them; null for a line that is only in the system. */
  symbol: string | null;
  fileType: string | null;
  description: string | null;
  line: number | null;
  file: CompareSide | null;
  system: CompareSide | null;
  /** The transaction in the system. */
  txId: number | null;
  differences: CompareField[];
  /** File rows that together match one transaction (several executions of one order). */
  executions: number;
  /** Why a file row could not be read (namespace import:reason). */
  reason?: string;
  /** The file's date, or the system's when the file has no such row. */
  rowDate: string;
}

export interface BrokerComparison {
  from: string;
  to: string;
  lines: CompareLine[];
}

/** Transactions entered a few days apart (settlement instead of trade date, a typing slip) are still paired. */
const NEARBY_DAYS = 5;
const ORDER_TYPES: readonly TxType[] = ['STOP_LOSS', 'TRAILING_STOP_LOSS'];

interface Item {
  hash: string;
  line: number;
  symbol: string;
  fileType: string;
  description: string;
  executions: number;
  tx: Tx;
}

/** "November 19, 2025 - December 31, 2025" as dates; null when it is written otherwise. */
export function parsePeriod(period: string | null): { from: string; to: string } | null {
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const dates = [...(period ?? '').matchAll(/([A-Za-z]+) (\d{1,2}), (\d{4})/g)].map((m) => {
    const month = MONTHS.indexOf(m[1]!.toLowerCase()) + 1;
    return month > 0 ? `${m[3]}-${String(month).padStart(2, '0')}-${m[2]!.padStart(2, '0')}` : null;
  });
  const from = dates[0];
  const to = dates[dates.length - 1];
  return from && to && from <= to ? { from, to } : null;
}

const sideOf = (t: Tx): CompareSide => ({
  date: t.tradeDate,
  securityId: t.securityId,
  quantity: t.type === 'FX_CONVERSION' ? null : t.quantity,
  price: t.type === 'FX_CONVERSION' ? t.fxRateIlsPerUsd : t.price,
  commission: dec(t.commission).plus(t.otherFee).toNumber(),
  amount: t.type === 'FX_CONVERSION' ? t.fxFromAmount : isTrade(t) ? null : t.amount,
  currency: t.type === 'FX_CONVERSION' ? t.fxFromCurrency : t.currency,
});
const isTrade = (t: Pick<Tx, 'type'>) => t.type === 'BUY' || t.type === 'SELL';

const far = (a: number | null, b: number | null, tolerance: number) =>
  a === null || b === null ? a !== b : dec(a).minus(b).abs().gt(tolerance);

function differencesOf(file: Tx, system: Tx): CompareField[] {
  const f = sideOf(file);
  const s = sideOf(system);
  const out: CompareField[] = [];
  if (f.date !== s.date) out.push('date');
  if (far(f.quantity, s.quantity, 0.000001)) out.push('quantity');
  // Half a cent, so an average of several executions typed with two decimals is not a difference.
  // A conversion without a stored rate is compared by its amounts only.
  if (far(f.price, s.price, 0.005) && !(file.type === 'FX_CONVERSION' && s.price === null)) out.push('price');
  if (far(f.commission, s.commission, 0.005)) out.push('commission');
  if (f.currency !== s.currency || far(f.amount, s.amount, 0.005)) out.push('amount');
  return out;
}

export function compareBroker(parsed: BrokerFile, ctx: BrokerPlanContext, links: BrokerLinks = {}): BrokerComparison {
  const accountId = ctx.account.id;
  const rows = readBrokerRows(parsed, withLinks(ctx.securities, parsed, links)).filter((r) => r.status !== 'excluded');
  const days = rows.map((r) => r.file.date).sort();
  const period = parsePeriod(parsed.period) ?? { from: days[0] ?? '', to: days[days.length - 1] ?? '' };

  const lines: Omit<CompareLine, 'rowDate'>[] = [];
  let items: Item[] = [];
  for (const r of rows) {
    const about = { line: r.line, symbol: r.file.symbol, fileType: r.file.type, description: r.file.description };
    if (r.txs.length === 0) {
      lines.push({
        key: r.hash, status: 'onlyFile', type: null, ...about, file: null, system: null, txId: null, differences: [], executions: 1, reason: r.reason,
      });
    }
    for (const x of r.txs) items.push({ ...about, hash: x.sourceHash!, executions: 1, tx: asTx(x, 0, accountId) });
  }

  // Orders are intentions and opening positions precede the broker's records: no statement shows them.
  const nearFrom = period.from && addDays(period.from, -NEARBY_DAYS);
  const nearTo = period.to && addDays(period.to, NEARBY_DAYS);
  let free: TxRecord[] = ctx.transactions.filter(
    (t) => t.accountId === accountId && !t.isOpening && !ORDER_TYPES.includes(t.type) && t.type !== 'ACCOUNT_RESET' && t.tradeDate >= nearFrom && t.tradeDate <= nearTo,
  );

  const pair = (item: Item, t: TxRecord) => {
    const differences = differencesOf(item.tx, t);
    free = free.filter((x) => x !== t);
    lines.push({
      key: item.hash, status: differences.length ? 'different' : 'match', type: item.tx.type,
      symbol: item.symbol, fileType: item.fileType, description: item.description, line: item.line,
      file: sideOf(item.tx), system: sideOf(t), txId: t.id, differences, executions: item.executions,
    });
  };
  /** One pass: each item takes the first free transaction the rule accepts. The strictest rules go first. */
  const pass = (accepts: (item: Item, t: TxRecord) => boolean) => {
    items = items.filter((item) => {
      const t = free.find((x) => accepts(item, x));
      if (t) pair(item, t);
      return !t;
    });
  };

  pass((i, t) => t.sourceHash === i.hash);
  pass((i, t) => isProbableDuplicate(i.tx, t) && differencesOf(i.tx, t).length === 0);
  pass((i, t) => isProbableDuplicate(i.tx, t));

  // Several executions of one order, entered as one transaction.
  const orders = new Map<string, Item[]>();
  for (const i of items) {
    if (!isTrade(i.tx)) continue;
    const key = `${i.tx.tradeDate}|${i.tx.type}|${i.tx.securityId}`;
    orders.set(key, [...(orders.get(key) ?? []), i]);
  }
  for (const group of orders.values()) {
    if (group.length < 2) continue;
    const quantity = group.reduce((sum, i) => sum.plus(dec(i.tx.quantity)), ZERO);
    const value = group.reduce((sum, i) => sum.plus(dec(i.tx.quantity).times(dec(i.tx.price))), ZERO);
    const commission = group.reduce((sum, i) => sum.plus(i.tx.commission), ZERO);
    const total: Item = {
      ...group[0]!,
      executions: group.length,
      tx: { ...group[0]!.tx, quantity: quantity.toNumber(), price: value.div(quantity).toDecimalPlaces(6).toNumber(), commission: commission.toNumber() },
    };
    const t = free.find((x) => isProbableDuplicate(total.tx, x));
    if (!t) continue;
    pair(total, t);
    items = items.filter((i) => !group.includes(i));
  }

  const near = (a: string, b: string) => a >= addDays(b, -NEARBY_DAYS) && a <= addDays(b, NEARBY_DAYS);
  // The same movement on a nearby date; then the same day and security with another quantity or amount.
  pass((i, t) => near(i.tx.tradeDate, t.tradeDate) && isProbableDuplicate({ ...i.tx, tradeDate: t.tradeDate }, t));
  pass((i, t) => i.tx.tradeDate === t.tradeDate && i.tx.type === t.type && i.tx.securityId === t.securityId && sideOf(i.tx).currency === sideOf(t).currency);

  for (const i of items) {
    lines.push({
      key: i.hash, status: 'onlyFile', type: i.tx.type, symbol: i.symbol, fileType: i.fileType, description: i.description, line: i.line,
      file: sideOf(i.tx), system: null, txId: null, differences: [], executions: 1,
    });
  }
  for (const t of free) {
    if (t.tradeDate < period.from || t.tradeDate > period.to) continue;
    lines.push({
      key: t.sourceHash ?? `tx:${t.id}`, status: 'onlySystem', type: t.type, symbol: null, fileType: null, description: t.notes, line: null,
      file: null, system: sideOf(t), txId: t.id, differences: [], executions: 1,
    });
  }
  const dates = new Map(rows.map((r) => [r.line, r.file.date]));
  const dateOf = (l: Omit<CompareLine, 'rowDate'>) => l.file?.date ?? l.system?.date ?? (l.line !== null ? dates.get(l.line) : undefined) ?? '';
  lines.sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || (a.line ?? 0) - (b.line ?? 0));
  return { ...period, lines: lines.map((l) => ({ ...l, rowDate: dateOf(l) })) };
}
