import DecimalBase from 'decimal.js';
import type { Currency, QuoteUnit } from './types';

/** Decimal type used for all money and quantity arithmetic in the engine. */
export const Decimal = DecimalBase.clone({ precision: 40, rounding: DecimalBase.ROUND_HALF_UP });
export type Decimal = InstanceType<typeof Decimal>;

export const ZERO = new Decimal(0);

export function dec(value: number | string | Decimal | null | undefined): Decimal {
  return value === null || value === undefined ? ZERO : new Decimal(value);
}

/** The money currency a quote unit settles in: ILA (agorot) settles in ILS. */
export function moneyCurrencyOf(unit: QuoteUnit): Currency {
  return unit === 'USD' ? 'USD' : 'ILS';
}

/** Converts a price in its quote unit to money. The only place agorot become shekels (spec §5). */
export function toMoney(price: number | Decimal | null | undefined, unit: QuoteUnit): Decimal {
  const p = dec(price);
  return unit === 'ILA' ? p.div(100) : p;
}

export const roundMoney = (x: Decimal): Decimal => x.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
export const round6 = (x: Decimal): Decimal => x.toDecimalPlaces(6, Decimal.ROUND_HALF_UP);

/** Rounding applied when storing (spec §4): money 2 dp; prices, quantities, rates 6 dp. */
export const storeMoney = (x: number | Decimal): number => roundMoney(dec(x)).toNumber();
export const store6 = (x: number | Decimal): number => round6(dec(x)).toNumber();

/** Money per currency. */
export interface CurrencyPair {
  ILS: Decimal;
  USD: Decimal;
}
export const zeroPair = (): CurrencyPair => ({ ILS: ZERO, USD: ZERO });
export function addTo(pair: CurrencyPair, currency: Currency, amount: Decimal): CurrencyPair {
  return { ...pair, [currency]: pair[currency].plus(amount) };
}
