// Pure logic of the Transactions log (spec §9.3): filters, default order and the cash effect.
import { txCashEffect, type SecurityUnits } from '../../../domain/cash';
import { resolveRange } from '../../components/filters';
import { addMonths } from '../../../domain/dates';
import { dec, round6, toMoney, type Decimal } from '../../../domain/money';
import { closingSide, optionCloseCash, optionCloseOrderTime, optionOpenCash, optionState } from '../../../domain/options';
import { TX_TYPES, type AccountFilter, type Currency, type OptionPosition, type Security, type Tx, type TxType } from '../../../domain/types';

/** Option actions listed in the log beside the transactions (owner, 2026-12-14). */
export const OPTION_EVENT_TYPES = ['OPTION_OPEN', 'OPTION_CLOSE', 'OPTION_EXPIRE'] as const;
export type OptionEventType = (typeof OPTION_EVENT_TYPES)[number];
export type LogType = TxType | OptionEventType;
export const LOG_TYPES: readonly LogType[] = [...TX_TYPES, ...OPTION_EVENT_TYPES];

/** The opening, closing or expiry of an option, as one line of the log. */
export interface OptionEvent {
  /** Key of its balance in cashBalancesAfter. */
  ref: string;
  type: OptionEventType;
  option: OptionPosition;
  /** The trade made: a sold option is bought back when it is closed. Null for an expiry. */
  side: 'BUY' | 'SELL' | null;
  date: string;
  time: string | null;
  /** Place in the day, see optionCloseOrderTime. */
  orderTime: string | null;
  /** Contracts, signed like the trade: − sold, + bought. */
  quantity: Decimal;
  price: number;
  commission: number;
  /** USD, commission included. */
  cash: Decimal;
}

export function optionEvents(options: readonly OptionPosition[]): OptionEvent[] {
  const out: OptionEvent[] = [];
  for (const o of options) {
    out.push({
      ref: `open:${o.id}`, type: 'OPTION_OPEN', option: o, side: o.side, date: o.openDate, time: o.openTime, orderTime: o.openTime,
      quantity: dec(o.quantity), price: o.openPrice, commission: o.openCommission, cash: optionOpenCash(o),
    });
    const cash = optionCloseCash(o);
    if (cash === null || o.closePrice === null || o.closeDate === null) continue;
    const expired = optionState(o) === 'EXPIRED';
    out.push({
      ref: `close:${o.id}`, type: expired ? 'OPTION_EXPIRE' : 'OPTION_CLOSE', option: o, side: expired ? null : closingSide(o.side),
      date: o.closeDate, time: o.closeTime, orderTime: optionCloseOrderTime(o),
      quantity: dec(o.quantity).neg(), price: o.closePrice, commission: o.closeCommission, cash,
    });
  }
  return out;
}

export interface Range {
  min: number | null;
  max: number | null;
}

export interface TxLogFilters {
  range: { from: string | null; to: string | null };
  account: AccountFilter;
  /** Action types to show; empty = all. */
  types: LogType[];
  ticker: string;
  name: string;
  quantity: Range;
  price: Range;
}

export function defaultLogFilters(today: string, account: AccountFilter): TxLogFilters {
  return {
    range: { from: addMonths(today, -1), to: today },
    account,
    types: [],
    ticker: '',
    name: '',
    quantity: { min: null, max: null },
    price: { min: null, max: null },
  };
}

/** Remembered action types made valid; a single type saved by an older version is kept. */
export function savedTypes(saved: { types?: unknown; type?: unknown }): LogType[] {
  const list: unknown[] = Array.isArray(saved.types) ? saved.types : [saved.type];
  return LOG_TYPES.filter((ty) => list.includes(ty));
}

const inRange = (v: Decimal | null, r: Range): boolean => {
  if (r.min === null && r.max === null) return true;
  if (v === null) return false;
  return (r.min === null || v.gte(r.min)) && (r.max === null || v.lte(r.max));
};

/**
 * Currency conversion as the log shows it (owner, 2026-12-14): quantity = the dollars converted,
 * price = the rate in ILS per USD, so quantity × price is the shekel side. Null for other actions.
 */
export function fxDeal(tx: Tx): { usd: Decimal; rate: Decimal | null } | null {
  if (tx.type !== 'FX_CONVERSION' || tx.fxFromAmount === null || tx.fxToAmount === null) return null;
  const fromUsd = tx.fxFromCurrency === 'USD';
  const usd = dec(fromUsd ? tx.fxFromAmount : tx.fxToAmount);
  const ils = dec(fromUsd ? tx.fxToAmount : tx.fxFromAmount);
  // Imported conversions may have no stored rate.
  return { usd, rate: tx.fxRateIlsPerUsd !== null ? dec(tx.fxRateIlsPerUsd) : usd.isZero() ? null : round6(ils.div(usd)) };
}

/** Units of a security action; the dollars of a currency conversion. */
export function logQuantity(tx: Tx): Decimal | null {
  return fxDeal(tx)?.usd ?? (tx.quantity === null ? null : dec(tx.quantity));
}

/** Price per unit in money (agorot shown as shekels), or the rate of a conversion, as the log displays it. */
export function moneyPrice(tx: Tx, securities: ReadonlyMap<number, Pick<Security, 'currency'>>): Decimal | null {
  const fx = fxDeal(tx);
  if (fx) return fx.rate;
  if (tx.price === null) return null;
  const unit = tx.securityId !== null ? securities.get(tx.securityId)?.currency : undefined;
  return toMoney(tx.price, unit ?? 'USD');
}

/** Whether a transaction passes the log filters. "All accounts" shows every account's history. */
export function matchesLogFilters(
  tx: Tx,
  f: TxLogFilters,
  securities: ReadonlyMap<number, Pick<Security, 'currency' | 'ticker' | 'name'>>,
): boolean {
  return matches(
    {
      date: tx.tradeDate, accountId: tx.accountId, type: tx.type, security: tx.securityId !== null ? securities.get(tx.securityId) : undefined,
      quantity: logQuantity(tx), price: moneyPrice(tx, securities),
    },
    f,
  );
}

/** The same filters for an option's line; ticker and name are those of the underlying. */
export function matchesOptionEvent(e: OptionEvent, f: TxLogFilters, securities: ReadonlyMap<number, Pick<Security, 'ticker' | 'name'>>): boolean {
  return matches(
    { date: e.date, accountId: e.option.accountId, type: e.type, security: securities.get(e.option.underlyingSecurityId), quantity: e.quantity, price: dec(e.price) },
    f,
  );
}

function matches(
  row: { date: string; accountId: number; type: LogType; security: Pick<Security, 'ticker' | 'name'> | undefined; quantity: Decimal | null; price: Decimal | null },
  f: TxLogFilters,
): boolean {
  const range = resolveRange(f.range);
  if (range.from !== null && row.date < range.from) return false;
  if (range.to !== null && row.date > range.to) return false;
  if (f.account !== 'ALL' && row.accountId !== f.account) return false;
  if (f.types.length > 0 && !f.types.includes(row.type)) return false;
  const ticker = f.ticker.trim().toLowerCase();
  if (ticker && !row.security?.ticker.toLowerCase().includes(ticker)) return false;
  const name = f.name.trim().toLowerCase();
  if (name && !row.security?.name.toLowerCase().includes(name)) return false;
  return inRange(row.quantity, f.quantity) && inRange(row.price, f.price);
}

/** An option's place among the transactions: after those of the same date and time, as in the cash computation. */
export function optionSortValue(e: OptionEvent): string {
  return `${e.date} ${e.orderTime ?? '99:99'} 1 ${String(e.option.id).padStart(12, '0')} ${e.type === 'OPTION_OPEN' ? 0 : 1}`;
}

/** Sort key of the date column: date, time (missing time after any time), then id. */
export function chronoSortValue(tx: Pick<Tx, 'tradeDate' | 'tradeTime' | 'id'>): string {
  return `${tx.tradeDate} ${tx.tradeTime ?? '99:99'} 0 ${String(tx.id).padStart(12, '0')}`;
}

export interface CashLeg {
  currency: Currency;
  amount: Decimal;
}

/**
 * What the cash-effect column shows: signed legs including fees (FX: both legs). An Account
 * Update shows the balances it resets to instead (`reset: true`).
 */
export function cashEffectLegs(tx: Tx, securities: SecurityUnits): { reset: boolean; legs: CashLeg[] } {
  if (tx.type === 'ACCOUNT_RESET') {
    return {
      reset: true,
      legs: [
        { currency: 'ILS', amount: dec(tx.resetCashIls) },
        { currency: 'USD', amount: dec(tx.resetCashUsd) },
      ],
    };
  }
  const e = txCashEffect(tx, securities);
  const legs: CashLeg[] = [];
  for (const c of ['ILS', 'USD'] as const) if (!e[c].isZero()) legs.push({ currency: c, amount: e[c] });
  // FX: the outgoing leg first.
  legs.sort((a, b) => Number(b.amount.isNegative()) - Number(a.amount.isNegative()));
  return { reset: false, legs };
}
