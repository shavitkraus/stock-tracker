// USD/ILS rate and currency conversion (spec §5.1, §8.5). Rates are always ILS per 1 USD.
import { dec, round6, roundMoney, type CurrencyPair, type Decimal } from './money';
import { nowInJerusalem } from './dates';
import type { Currency } from './types';

export const otherCurrency = (c: Currency): Currency => (c === 'USD' ? 'ILS' : 'USD');

/** Converts an amount between ILS and USD at `rate` ILS per USD. Unrounded. */
export function convert(amount: Decimal, from: Currency, to: Currency, rate: Decimal | number): Decimal {
  if (from === to) return amount;
  return from === 'USD' ? amount.times(rate) : amount.div(rate);
}

/** Expresses a per-currency pair as one total in `to`. */
export function pairTotal(pair: CurrencyPair, to: Currency, rate: Decimal | number): Decimal {
  return convert(pair.ILS, 'ILS', to, rate).plus(convert(pair.USD, 'USD', to, rate));
}

export interface Conversion {
  toCurrency: Currency;
  /** Rounded to 2 dp: this is what is stored and what cash uses. */
  toAmount: Decimal;
  /** ILS per USD, 6 dp. */
  rate: Decimal;
  /** The read-only "conversion factor": 1 ÷ rate for ILS→USD, rate for USD→ILS. */
  factor: Decimal;
}

function factorFor(from: Currency, rate: Decimal): Decimal {
  return from === 'ILS' ? dec(1).div(rate) : rate;
}

/** From-amount and rate given: compute the to-amount. */
export function conversionFromRate(from: Currency, fromAmount: number | Decimal, rate: number | Decimal): Conversion {
  const r = dec(rate);
  if (r.lte(0)) throw new Error('Rate must be positive');
  return {
    toCurrency: otherCurrency(from),
    toAmount: roundMoney(convert(dec(fromAmount), from, otherCurrency(from), r)),
    rate: round6(r),
    factor: factorFor(from, r),
  };
}

/** From-amount and the to-amount actually received given: recompute the rate (6 dp) and factor. */
export function conversionFromAmounts(from: Currency, fromAmount: number | Decimal, toAmount: number | Decimal): Conversion {
  const f = dec(fromAmount);
  const t = dec(toAmount);
  if (f.lte(0) || t.lte(0)) throw new Error('Amounts must be positive');
  const rate = round6(from === 'ILS' ? f.div(t) : t.div(f));
  return { toCurrency: otherCurrency(from), toAmount: roundMoney(t), rate, factor: factorFor(from, rate) };
}

export interface StoredRate {
  rate: number;
  rateDate: string;
  fetchedAt: string;
  source: 'BOI' | 'FRANKFURTER_BOI' | 'MANUAL';
}

export interface ManualOverride {
  rate: number;
  setAt: string;
}

export interface EffectiveRate {
  rate: Decimal;
  /** Publication date of the rate, or the date the override was set. */
  date: string;
  isManual: boolean;
  /** True when an automatic rate newer than the override has arrived: the override should be cleared. */
  overrideExpired: boolean;
}

/**
 * The rate every screen uses (spec §5.1): a manual override wins until an automatic rate
 * fetched after it arrives. `latest` is the newest automatic rate known.
 */
export function effectiveRate(latest: StoredRate | null, override: ManualOverride | null): EffectiveRate | null {
  const overrideExpired = Boolean(override && latest && latest.fetchedAt > override.setAt);
  if (override && !overrideExpired) {
    // The override's date is its calendar day in Israel, not the UTC day of setAt.
    const setAt = new Date(override.setAt);
    const date = Number.isNaN(setAt.getTime()) ? override.setAt.slice(0, 10) : nowInJerusalem(setAt).date;
    return { rate: dec(override.rate), date, isManual: true, overrideExpired: false };
  }
  if (!latest) return null;
  return { rate: dec(latest.rate), date: latest.rateDate, isManual: false, overrideExpired };
}
