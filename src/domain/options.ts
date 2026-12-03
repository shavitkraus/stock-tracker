// Options (SPEC_ADDENDUM §D). Money is always USD; one contract = 100 units.
import { dec, roundMoney, type Decimal } from './money';
import type { OptionPosition } from './types';

export const CONTRACT_MULTIPLIER = 100;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `HPE Nov06'26 76 C` — ticker, MonDD'YY, strike, C/P. */
export function optionDisplayName(ticker: string, expiryDate: string, strike: number, type: 'CALL' | 'PUT'): string {
  const [y, m, d] = expiryDate.split('-');
  const month = MONTHS[Number(m) - 1] ?? '???';
  return `${ticker} ${month}${d}'${y!.slice(2)} ${dec(strike).toString()} ${type === 'CALL' ? 'C' : 'P'}`;
}

/** Signed total = quantity × price × 100: negative for a sold option (shown on the screen and form). */
export function optionTotal(quantity: number, price: number): Decimal {
  return roundMoney(dec(quantity).times(price).times(CONTRACT_MULTIPLIER));
}

/** USD cash effect of opening: selling adds the premium, buying pays it; commission always reduces cash. */
export function optionOpenCash(o: Pick<OptionPosition, 'quantity' | 'openPrice' | 'openCommission'>): Decimal {
  return dec(o.quantity).times(o.openPrice).times(CONTRACT_MULTIPLIER).neg().minus(o.openCommission);
}

/** USD cash effect of closing (the opposite trade), or null while open. */
export function optionCloseCash(
  o: Pick<OptionPosition, 'quantity' | 'closePrice' | 'closeCommission'>,
): Decimal | null {
  if (o.closePrice === null) return null;
  return dec(o.quantity).times(o.closePrice).times(CONTRACT_MULTIPLIER).minus(o.closeCommission);
}

/** Realised P/L in USD = quantity × (close − open) × 100 − commissions; null while open. */
export function optionRealisedPl(o: OptionPosition): Decimal | null {
  const close = optionCloseCash(o);
  return close === null ? null : optionOpenCash(o).plus(close);
}

/** Realised P/L as a percentage of the premium paid or received. */
export function optionRealisedPlPct(o: OptionPosition): Decimal | null {
  const pl = optionRealisedPl(o);
  const premium = dec(o.quantity).abs().times(o.openPrice).times(CONTRACT_MULTIPLIER);
  return pl === null || premium.isZero() ? null : pl.div(premium).times(100);
}

export type OptionState = 'OPEN' | 'CLOSED' | 'EXPIRED';

export function optionState(o: Pick<OptionPosition, 'closePrice' | 'closeReason'>): OptionState {
  if (o.closePrice === null) return 'OPEN';
  return o.closeReason === 'EXPIRED' ? 'EXPIRED' : 'CLOSED';
}

/** Expired = the expiry date has passed (the option trades on its expiry day). */
export function isPastExpiry(o: Pick<OptionPosition, 'expiryDate'>, today: string): boolean {
  return o.expiryDate < today;
}

/** Open options whose expiry has passed: they are closed at price 0 on their expiry date. */
export function optionsToExpire(options: readonly OptionPosition[], today: string): OptionPosition[] {
  return options.filter((o) => o.closePrice === null && isPastExpiry(o, today));
}

/** The closing side is the opposite of the opening side. */
export function closingSide(side: 'BUY' | 'SELL'): 'BUY' | 'SELL' {
  return side === 'BUY' ? 'SELL' : 'BUY';
}
