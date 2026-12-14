// Dashboard allocation donut (spec §9.1): holdings by market value, converted to USD, one slice
// per security (summed across the accounts in scope), labelled by ticker. Small slices are
// grouped into "Other". All arithmetic is Decimal; the chart only gets numbers for geometry.
import { convert } from '../../../domain/fx';
import { ZERO, type Decimal } from '../../../domain/money';
import type { Currency } from '../../../domain/types';

/** Slices below this share (in %) are grouped into "Other". */
export const OTHER_THRESHOLD_PCT = 2;

/** At most this many securities get their own slice and colour; the rest are grouped into "Other". */
export const MAX_SLICES = 8;

export const OTHER_KEY = 'OTHER';

export interface AllocationInput {
  securityId: number;
  security: { ticker: string };
  moneyCurrency: Currency;
  /** In the money currency; null when the security has no price (left out). */
  marketValue: Decimal | null;
}

export interface AllocationSlice {
  /** Security id as a string, or OTHER_KEY. */
  key: string;
  /** Ticker; empty for "Other" (the UI shows a translated label). */
  ticker: string;
  isOther: boolean;
  valueUsd: Decimal;
  /** Share of the total, 0–100. */
  pct: Decimal;
  /** Tickers grouped into "Other" (empty for a normal slice). */
  members: string[];
}

export interface Allocation {
  slices: AllocationSlice[];
  totalUsd: Decimal;
}

/**
 * Builds the donut slices. `rate` is ILS per USD; when it is null, ILS-valued holdings cannot be
 * converted and the result is null (unless every priced holding is in USD).
 */
export function buildAllocation(
  rows: readonly AllocationInput[],
  rate: Decimal | null,
  thresholdPct: number = OTHER_THRESHOLD_PCT,
): Allocation | null {
  const bySecurity = new Map<number, { ticker: string; valueUsd: Decimal }>();
  for (const r of rows) {
    if (r.marketValue === null) continue;
    if (r.moneyCurrency === 'ILS' && rate === null) return null;
    const usd = convert(r.marketValue, r.moneyCurrency, 'USD', rate ?? 1);
    const prev = bySecurity.get(r.securityId);
    bySecurity.set(r.securityId, { ticker: r.security.ticker, valueUsd: (prev?.valueUsd ?? ZERO).plus(usd) });
  }

  const entries = [...bySecurity.entries()].filter(([, v]) => v.valueUsd.gt(0));
  const totalUsd = entries.reduce((sum, [, v]) => sum.plus(v.valueUsd), ZERO);
  if (totalUsd.isZero()) return { slices: [], totalUsd };

  const all: AllocationSlice[] = entries
    .map(([id, v]) => ({
      key: String(id),
      ticker: v.ticker,
      isOther: false,
      valueUsd: v.valueUsd,
      pct: v.valueUsd.div(totalUsd).times(100),
      members: [],
    }))
    .sort((a, b) => b.valueUsd.comparedTo(a.valueUsd) || a.ticker.localeCompare(b.ticker));

  // Sorted by value, so the ones over the threshold come first.
  const named = Math.min(all.filter((s) => s.pct.gte(thresholdPct)).length, MAX_SLICES);
  const big = all.slice(0, named);
  const small = all.slice(named);
  // Grouping a single small slice gains nothing: keep it under its own ticker.
  if (all.length <= MAX_SLICES && small.length < 2) return { slices: all, totalUsd };

  const otherValue = small.reduce((sum, s) => sum.plus(s.valueUsd), ZERO);
  return {
    totalUsd,
    slices: [
      ...big,
      {
        key: OTHER_KEY,
        ticker: '',
        isOther: true,
        valueUsd: otherValue,
        pct: otherValue.div(totalUsd).times(100),
        members: small.map((s) => s.ticker),
      },
    ],
  };
}
