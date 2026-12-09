// Default commissions per account (owner request, 2026-12-07). Each account has up to four fee
// sets: stocks and options, each in ₪ and in $. A set's amounts are in its own money currency
// (₪ for ILS, also for securities quoted in agorot), like the commission field of a trade.
import { dec, moneyCurrencyOf, roundMoney } from './money';
import type { Currency, QuoteUnit } from './types';

export type FeeInstrument = 'STOCK' | 'OPTION';
export const FEE_INSTRUMENTS: readonly FeeInstrument[] = ['STOCK', 'OPTION'];
export const FEE_CURRENCIES: readonly Currency[] = ['ILS', 'USD'];

/** One fee set. Every part is optional (null = not set) and never negative. */
export interface FeeSet {
  /** Amount per unit: per share for stocks, per contract for options. */
  perUnit: number | null;
  /** The fee is never lower than this. */
  minimum: number | null;
}

export type FeeKey = `${FeeInstrument}_${Currency}`;
export const FEE_KEYS: readonly FeeKey[] = ['STOCK_ILS', 'STOCK_USD', 'OPTION_ILS', 'OPTION_USD'];
export const feeKey = (instrument: FeeInstrument, currency: Currency): FeeKey => `${instrument}_${currency}`;

/** The fee sets of one account, by instrument and currency; a missing key = no defaults. */
export type AccountFees = Partial<Record<FeeKey, FeeSet>>;

export const emptyFeeSet = (): FeeSet => ({ perUnit: null, minimum: null });

/** True when nothing of the set is filled in (such a set never fills a commission). */
export function isEmptyFeeSet(set: FeeSet | null | undefined): boolean {
  return !set || (set.perUnit === null && set.minimum === null);
}

/**
 * The default commission of a trade: max(minimum, |quantity| × per unit), rounded to 2 dp (no
 * fixed per-trade part: owner decision 2026-12-07). Null when the set is missing or empty (the
 * form then leaves the commission as it is), or when the quantity is not a finite number. Sold options have a negative quantity: the absolute
 * value counts.
 */
export function defaultCommission(set: FeeSet | null | undefined, quantity: number): number | null {
  if (isEmptyFeeSet(set) || !Number.isFinite(quantity)) return null;
  const s = set!;
  const variable = dec(Math.abs(quantity)).times(dec(s.perUnit));
  const minimum = dec(s.minimum);
  return roundMoney(variable.gt(minimum) ? variable : minimum).toNumber();
}

/** The money currency whose fee set applies to a security quoted in `unit` (agorot → ₪). */
export const feeCurrencyOf = (unit: QuoteUnit): Currency => moneyCurrencyOf(unit);

/** The account's default commission for a trade, or null when it has no matching set. */
export function accountDefaultCommission(
  fees: AccountFees | undefined,
  instrument: FeeInstrument,
  unit: QuoteUnit,
  quantity: number,
): number | null {
  return defaultCommission(fees?.[feeKey(instrument, feeCurrencyOf(unit))], quantity);
}
