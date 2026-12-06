// Risk figures of a catalogue strategy for the screens: bounds (LIMITED / LARGE / UNLIMITED), best
// and worst P/L at expiry over prices [0, ∞), the slope below the lowest strike, and the net premium
// of the worked example. Amounts are signed P/L: the worst P/L ("max loss") is negative when the
// position can lose, and every screen shows it that way (e.g. -$280).
import { payoffAtExpiry, payoffExtremes, riskProfile, type Bound, type CatalogStrategy } from '../../../domain/strategyCatalog';

export type RiskBound = Bound;

const multiExpiry = (s: CatalogStrategy) => payoffAtExpiry(s, s.spot) === null;

/**
 * P/L change per $1 of underlying between 0 and the lowest strike (the payoff is linear there);
 * 0 for multi-expiry strategies. Positive: the P/L falls as the price falls towards 0.
 */
export function downsideSlope(s: CatalogStrategy): number {
  if (multiExpiry(s)) return 0;
  const strikes = s.legs.filter((l) => l.strike !== undefined).map((l) => l.strike!);
  const low = Math.min(...strikes, s.spot);
  if (!(low > 0)) return 0;
  return (payoffAtExpiry(s, low)! - payoffAtExpiry(s, 0)!) / low;
}

/** Bounds of profit and loss (riskProfile no longer returns null; kept defensive). */
export function riskBounds(s: CatalogStrategy): { maxProfit: RiskBound; maxLoss: RiskBound } {
  return riskProfile(s) ?? { maxProfit: 'LIMITED', maxLoss: 'LIMITED' };
}

export interface Extremes {
  /** Best P/L at expiry; null = unlimited. */
  maxProfit: number | null;
  /** Worst P/L at expiry, signed (negative for a loss); null = unlimited. */
  maxLoss: number | null;
}

/** Worst and best P/L over prices [0, ∞); null for multi-expiry strategies. */
export function strategyExtremes(s: CatalogStrategy): Extremes | null {
  return payoffExtremes(s);
}

/** Net premium of the worked example: what is paid (debit) or received (credit), per the example's quantities. */
export function netPremium(s: CatalogStrategy): { kind: 'DEBIT' | 'CREDIT' | 'EVEN'; amount: number } {
  let cash = 0;
  for (const l of s.legs) cash += (l.side === 'BUY' ? -1 : 1) * l.qty * 100 * l.premium;
  cash = Math.round(cash * 100) / 100;
  return { kind: cash < 0 ? 'DEBIT' : cash > 0 ? 'CREDIT' : 'EVEN', amount: Math.abs(cash) };
}
