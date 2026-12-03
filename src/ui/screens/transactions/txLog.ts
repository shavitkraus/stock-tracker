// Pure logic of the Transactions log (spec §9.3): filters, default order and the cash effect.
import { txCashEffect, type SecurityUnits } from '../../../domain/cash';
import { resolveRange } from '../../components/filters';
import { addMonths } from '../../../domain/dates';
import { dec, toMoney, type Decimal } from '../../../domain/money';
import type { AccountFilter, Currency, Security, Tx, TxType } from '../../../domain/types';

export interface Range {
  min: number | null;
  max: number | null;
}

export interface TxLogFilters {
  range: { from: string | null; to: string | null };
  account: AccountFilter;
  type: TxType | 'ALL';
  ticker: string;
  name: string;
  quantity: Range;
  price: Range;
}

export function defaultLogFilters(today: string, account: AccountFilter): TxLogFilters {
  return {
    range: { from: addMonths(today, -1), to: today },
    account,
    type: 'ALL',
    ticker: '',
    name: '',
    quantity: { min: null, max: null },
    price: { min: null, max: null },
  };
}

const inRange = (v: Decimal | null, r: Range): boolean => {
  if (r.min === null && r.max === null) return true;
  if (v === null) return false;
  return (r.min === null || v.gte(r.min)) && (r.max === null || v.lte(r.max));
};

/** Price per unit in money (agorot shown as shekels), as the log displays it. */
export function moneyPrice(tx: Tx, securities: ReadonlyMap<number, Pick<Security, 'currency'>>): Decimal | null {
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
  const d = tx.tradeDate;
  const range = resolveRange(f.range);
  if (range.from !== null && d < range.from) return false;
  if (range.to !== null && d > range.to) return false;
  if (f.account !== 'ALL' && tx.accountId !== f.account) return false;
  if (f.type !== 'ALL' && tx.type !== f.type) return false;
  const sec = tx.securityId !== null ? securities.get(tx.securityId) : undefined;
  const ticker = f.ticker.trim().toLowerCase();
  if (ticker && !sec?.ticker.toLowerCase().includes(ticker)) return false;
  const name = f.name.trim().toLowerCase();
  if (name && !sec?.name.toLowerCase().includes(name)) return false;
  if (!inRange(tx.quantity === null ? null : dec(tx.quantity), f.quantity)) return false;
  if (!inRange(moneyPrice(tx, securities), f.price)) return false;
  return true;
}

/** Sort key of the date column: date, time (missing time after any time), then id. */
export function chronoSortValue(tx: Pick<Tx, 'tradeDate' | 'tradeTime' | 'id'>): string {
  return `${tx.tradeDate} ${tx.tradeTime ?? '99:99'} ${String(tx.id).padStart(12, '0')}`;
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
