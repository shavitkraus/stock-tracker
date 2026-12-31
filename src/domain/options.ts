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

/**
 * Time at which the close is placed in the day's order: a close on the opening day never comes
 * before the opening, also when the opening has no time.
 */
export function optionCloseOrderTime(o: Pick<OptionPosition, 'openDate' | 'openTime' | 'closeDate' | 'closeTime'>): string | null {
  if (o.closeDate !== o.openDate || o.closeTime === null) return o.closeTime;
  return o.openTime === null || o.closeTime < o.openTime ? o.openTime : o.closeTime;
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

// ---- Manual prices, broker-style figures (SPEC_ADDENDUM §D.7) ----
// All in USD, signed by the quantity (a written option has a negative cost basis and value).
// Commissions are left out, as on the broker's screen. Null when the inputs are missing.

type Priced = Pick<OptionPosition, 'quantity' | 'openPrice' | 'closePrice' | 'lastPrice' | 'prevPrice'>;
const has = (n: number | null | undefined): n is number => n !== null && n !== undefined;

/** Cost basis = quantity × open price × 100 (signed). */
export function optionCostBasis(o: Pick<OptionPosition, 'quantity' | 'openPrice'>): Decimal {
  return roundMoney(dec(o.quantity).times(o.openPrice).times(CONTRACT_MULTIPLIER));
}

/** Market value = quantity × last price × 100 (signed); null without a price. */
export function optionMarketValue(o: Pick<OptionPosition, 'quantity' | 'lastPrice'>): Decimal | null {
  return has(o.lastPrice) ? roundMoney(dec(o.quantity).times(o.lastPrice).times(CONTRACT_MULTIPLIER)) : null;
}

/** Change of the price in percent: (last − previous) ÷ previous × 100; null without both, or previous 0. */
export function optionChangePct(o: Pick<OptionPosition, 'lastPrice' | 'prevPrice'>): Decimal | null {
  if (!has(o.lastPrice) || !has(o.prevPrice) || o.prevPrice === 0) return null;
  return dec(o.lastPrice).minus(o.prevPrice).div(o.prevPrice).times(100);
}

/** Daily P&L = quantity × (last − previous) × 100; null without both prices or once closed. */
export function optionDailyPl(o: Priced): Decimal | null {
  if (o.closePrice !== null || !has(o.lastPrice) || !has(o.prevPrice)) return null;
  return roundMoney(dec(o.quantity).times(dec(o.lastPrice).minus(o.prevPrice)).times(CONTRACT_MULTIPLIER));
}

/** Unrealised P/L = market value − cost basis, open options only; null without a price. */
export function optionUnrealisedPl(o: Priced): Decimal | null {
  if (o.closePrice !== null) return null;
  const mv = optionMarketValue(o);
  return mv === null ? null : mv.minus(optionCostBasis(o));
}

/**
 * Intrinsic price per share: what exercising now is worth, never below 0. Call = underlying − strike,
 * put = strike − underlying. Null without a price of the underlying.
 */
export function optionIntrinsic(o: Pick<OptionPosition, 'optionType' | 'strike'>, underlyingPrice: number | null | undefined): Decimal | null {
  if (!has(underlyingPrice)) return null;
  const diff = o.optionType === 'CALL' ? dec(underlyingPrice).minus(o.strike) : dec(o.strike).minus(underlyingPrice);
  return diff.isNegative() ? dec(0) : diff;
}

/**
 * Extrinsic price (time value) per share = last price − intrinsic; null without either. Negative when the
 * manual last price is older than the underlying's: shown as it is, a sign that the price needs updating.
 */
export function optionExtrinsic(
  o: Pick<OptionPosition, 'optionType' | 'strike' | 'lastPrice'>,
  underlyingPrice: number | null | undefined,
): Decimal | null {
  const intrinsic = optionIntrinsic(o, underlyingPrice);
  return intrinsic === null || !has(o.lastPrice) ? null : dec(o.lastPrice).minus(intrinsic);
}

/** Instrument name in the broker's style: `QQQ Jan15'27 600 Put`. */
export function optionBrokerName(ticker: string, expiryDate: string, strike: number, type: 'CALL' | 'PUT'): string {
  return optionDisplayName(ticker, expiryDate, strike, type).replace(/ [CP]$/, type === 'CALL' ? ' Call' : ' Put');
}
