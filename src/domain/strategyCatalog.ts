// Built-in catalogue of option strategy types (owner request, 2026-12-05). Each entry is shown in
// the Strategies list with a short explanation (texts in locales/<lang>/strategyCatalog.json, key =
// entry key), its risk profile and an illustrative payoff diagram at expiry.
//
// CONTRACT shared by the content and the screens — keep these exports and their shapes:
//   STRATEGY_LEVELS, StrategyLevel, StrategyBias, ExampleLeg, CatalogStrategy, STRATEGY_CATALOG,
//   STRATEGY_GROUPS, catalogByKey, payoffAtExpiry, payoffCurve, PayoffCurve, Bound, riskProfile,
//   payoffExtremes.
// The explanations are written for this app; they are not copied from any website.

export const STRATEGY_LEVELS = ['NOVICE', 'INTERMEDIATE', 'ADVANCED', 'EXPERT'] as const;
export type StrategyLevel = (typeof STRATEGY_LEVELS)[number];

/** Colour family in the list: bullish green, bearish red, neutral grey, volatility purple, income blue. */
export type StrategyBias = 'BULLISH' | 'BEARISH' | 'NEUTRAL' | 'VOLATILITY' | 'INCOME';

/** One leg of the worked example (underlying at `spot`). Prices are per share; one contract = 100 shares. */
export interface ExampleLeg {
  kind: 'CALL' | 'PUT' | 'STOCK';
  side: 'BUY' | 'SELL';
  /** Contracts (for STOCK: lots of 100 shares). */
  qty: number;
  /** Options only. */
  strike?: number;
  /** Options: premium per share paid or received. STOCK: purchase or sale price. */
  premium: number;
  /** Strike label shown on the diagram, e.g. "A". */
  label?: string;
  /** Calendar and diagonal spreads: which expiry the leg belongs to. Default NEAR. */
  expiry?: 'NEAR' | 'FAR';
}

export interface CatalogStrategy {
  /** Stable id, kebab-case English, e.g. "covered-call". Stored in option_strategies.catalog_key. */
  key: string;
  /** English name as commonly used, e.g. "Covered Call". Shown in both languages. */
  name: string;
  level: StrategyLevel;
  /** Group within the level, an i18n key under strategyCatalog:group, e.g. "creditSpreads". */
  group: string;
  bias: StrategyBias;
  /** Worked example: underlying price and the legs. */
  spot: number;
  legs: ExampleLeg[];
}

/** Group order within each level (i18n keys under strategyCatalog:group). */
export const STRATEGY_GROUPS: Record<StrategyLevel, string[]> = {
  NOVICE: ['basic', 'income', 'other'],
  INTERMEDIATE: ['creditSpreads', 'neutral', 'calendarSpreads', 'debitSpreads', 'directional', 'other'],
  ADVANCED: ['naked', 'neutral', 'ratioSpreads', 'income', 'directional', 'ladders', 'other'],
  EXPERT: ['ratioSpreads', 'synthetic', 'arbitrage', 'other'],
};

// Worked-example price sheet (underlying at 100, near expiry about 45 days, far expiry about 3 months).
// Puts and calls satisfy put-call parity (C − P = S − K, rates ignored); OTM options get cheaper the
// further out they are.
//   Strike     80     85     90     92.5   95     100    102.5  105    107.5  110
//   Call near  20.60  16.00  11.50  —      7.50   4.20   3.00   2.00   1.30   0.80
//   Put  near  0.60   1.00   1.50   1.95   2.50   4.20   5.50   7.00   —      10.80
//   Call far   —      —      12.60  —      9.00   6.00   —      3.80   —      2.20
//   Put  far   —      —      2.60   —      4.00   6.00   —      8.80   —      12.20

type Side = ExampleLeg['side'];

function call(side: Side, strike: number, premium: number, label: string, qty = 1, expiry?: 'FAR'): ExampleLeg {
  return { kind: 'CALL', side, qty, strike, premium, label, ...(expiry ? { expiry } : {}) };
}
function put(side: Side, strike: number, premium: number, label: string, qty = 1, expiry?: 'FAR'): ExampleLeg {
  return { kind: 'PUT', side, qty, strike, premium, label, ...(expiry ? { expiry } : {}) };
}
function stock(side: Side): ExampleLeg {
  return { kind: 'STOCK', side, qty: 1, premium: 100 };
}

/** Keys are literal and stable (stored in the database): never derive them from the name. */
function entry(key: string, name: string, level: StrategyLevel, group: string, bias: StrategyBias, legs: ExampleLeg[]): CatalogStrategy {
  return { key, name, level, group, bias, spot: 100, legs };
}

export const STRATEGY_CATALOG: readonly CatalogStrategy[] = [
  // ── NOVICE ──────────────────────────────────────────────────────────────────────────────
  entry('long-call', 'Long Call', 'NOVICE', 'basic', 'BULLISH', [call('BUY', 100, 4.2, 'A')]),
  entry('long-put', 'Long Put', 'NOVICE', 'basic', 'BEARISH', [put('BUY', 100, 4.2, 'A')]),
  entry('covered-call', 'Covered Call', 'NOVICE', 'income', 'INCOME', [stock('BUY'), call('SELL', 105, 2.0, 'A')]),
  entry('cash-secured-put', 'Cash-Secured Put', 'NOVICE', 'income', 'INCOME', [put('SELL', 95, 2.5, 'A')]),
  entry('protective-put', 'Protective Put', 'NOVICE', 'other', 'BULLISH', [stock('BUY'), put('BUY', 95, 2.5, 'A')]),

  // ── INTERMEDIATE ────────────────────────────────────────────────────────────────────────
  entry('bull-put-spread', 'Bull Put Spread', 'INTERMEDIATE', 'creditSpreads', 'BULLISH', [put('BUY', 90, 1.5, 'A'), put('SELL', 95, 2.5, 'B')]),
  entry('bear-call-spread', 'Bear Call Spread', 'INTERMEDIATE', 'creditSpreads', 'BEARISH', [call('SELL', 105, 2.0, 'A'), call('BUY', 110, 0.8, 'B')]),
  entry('iron-butterfly', 'Iron Butterfly', 'INTERMEDIATE', 'neutral', 'NEUTRAL', [
    put('BUY', 90, 1.5, 'A'),
    put('SELL', 100, 4.2, 'B'),
    call('SELL', 100, 4.2, 'B'),
    call('BUY', 110, 0.8, 'C'),
  ]),
  entry('iron-condor', 'Iron Condor', 'INTERMEDIATE', 'neutral', 'NEUTRAL', [
    put('BUY', 90, 1.5, 'A'),
    put('SELL', 95, 2.5, 'B'),
    call('SELL', 105, 2.0, 'C'),
    call('BUY', 110, 0.8, 'D'),
  ]),
  entry('long-put-butterfly', 'Long Put Butterfly', 'INTERMEDIATE', 'neutral', 'NEUTRAL', [
    put('BUY', 95, 2.5, 'A'),
    put('SELL', 100, 4.2, 'B', 2),
    put('BUY', 105, 7.0, 'C'),
  ]),
  entry('long-call-butterfly', 'Long Call Butterfly', 'INTERMEDIATE', 'neutral', 'NEUTRAL', [
    call('BUY', 95, 7.5, 'A'),
    call('SELL', 100, 4.2, 'B', 2),
    call('BUY', 105, 2.0, 'C'),
  ]),
  entry('calendar-call-spread', 'Calendar Call Spread', 'INTERMEDIATE', 'calendarSpreads', 'NEUTRAL', [
    call('SELL', 100, 4.2, 'A'),
    call('BUY', 100, 6.0, 'A', 1, 'FAR'),
  ]),
  entry('calendar-put-spread', 'Calendar Put Spread', 'INTERMEDIATE', 'calendarSpreads', 'NEUTRAL', [
    put('SELL', 100, 4.2, 'A'),
    put('BUY', 100, 6.0, 'A', 1, 'FAR'),
  ]),
  entry('diagonal-call-spread', 'Diagonal Call Spread', 'INTERMEDIATE', 'calendarSpreads', 'BULLISH', [
    call('BUY', 95, 9.0, 'A', 1, 'FAR'),
    call('SELL', 105, 2.0, 'B'),
  ]),
  entry('diagonal-put-spread', 'Diagonal Put Spread', 'INTERMEDIATE', 'calendarSpreads', 'BEARISH', [
    put('SELL', 95, 2.5, 'A'),
    put('BUY', 105, 8.8, 'B', 1, 'FAR'),
  ]),
  entry('bull-call-spread', 'Bull Call Spread', 'INTERMEDIATE', 'debitSpreads', 'BULLISH', [call('BUY', 100, 4.2, 'A'), call('SELL', 105, 2.0, 'B')]),
  entry('bear-put-spread', 'Bear Put Spread', 'INTERMEDIATE', 'debitSpreads', 'BEARISH', [put('SELL', 95, 2.5, 'A'), put('BUY', 100, 4.2, 'B')]),
  entry('inverse-iron-butterfly', 'Inverse Iron Butterfly', 'INTERMEDIATE', 'directional', 'VOLATILITY', [
    put('SELL', 90, 1.5, 'A'),
    put('BUY', 100, 4.2, 'B'),
    call('BUY', 100, 4.2, 'B'),
    call('SELL', 110, 0.8, 'C'),
  ]),
  entry('inverse-iron-condor', 'Inverse Iron Condor', 'INTERMEDIATE', 'directional', 'VOLATILITY', [
    put('SELL', 90, 1.5, 'A'),
    put('BUY', 95, 2.5, 'B'),
    call('BUY', 105, 2.0, 'C'),
    call('SELL', 110, 0.8, 'D'),
  ]),
  entry('short-put-butterfly', 'Short Put Butterfly', 'INTERMEDIATE', 'directional', 'VOLATILITY', [
    put('SELL', 95, 2.5, 'A'),
    put('BUY', 100, 4.2, 'B', 2),
    put('SELL', 105, 7.0, 'C'),
  ]),
  entry('short-call-butterfly', 'Short Call Butterfly', 'INTERMEDIATE', 'directional', 'VOLATILITY', [
    call('SELL', 95, 7.5, 'A'),
    call('BUY', 100, 4.2, 'B', 2),
    call('SELL', 105, 2.0, 'C'),
  ]),
  entry('straddle', 'Straddle', 'INTERMEDIATE', 'directional', 'VOLATILITY', [put('BUY', 100, 4.2, 'A'), call('BUY', 100, 4.2, 'A')]),
  entry('strangle', 'Strangle', 'INTERMEDIATE', 'directional', 'VOLATILITY', [put('BUY', 95, 2.5, 'A'), call('BUY', 105, 2.0, 'B')]),
  entry('collar', 'Collar', 'INTERMEDIATE', 'other', 'BULLISH', [stock('BUY'), put('BUY', 95, 2.5, 'A'), call('SELL', 105, 2.0, 'B')]),

  // ── ADVANCED ────────────────────────────────────────────────────────────────────────────
  entry('short-put', 'Short Put', 'ADVANCED', 'naked', 'BULLISH', [put('SELL', 95, 2.5, 'A')]),
  entry('short-call', 'Short Call', 'ADVANCED', 'naked', 'BEARISH', [call('SELL', 105, 2.0, 'A')]),
  entry('short-straddle', 'Short Straddle', 'ADVANCED', 'neutral', 'NEUTRAL', [put('SELL', 100, 4.2, 'A'), call('SELL', 100, 4.2, 'A')]),
  entry('short-strangle', 'Short Strangle', 'ADVANCED', 'neutral', 'NEUTRAL', [put('SELL', 95, 2.5, 'A'), call('SELL', 105, 2.0, 'B')]),
  entry('long-call-condor', 'Long Call Condor', 'ADVANCED', 'neutral', 'NEUTRAL', [
    call('BUY', 90, 11.5, 'A'),
    call('SELL', 95, 7.5, 'B'),
    call('SELL', 105, 2.0, 'C'),
    call('BUY', 110, 0.8, 'D'),
  ]),
  entry('long-put-condor', 'Long Put Condor', 'ADVANCED', 'neutral', 'NEUTRAL', [
    put('BUY', 90, 1.5, 'A'),
    put('SELL', 95, 2.5, 'B'),
    put('SELL', 105, 7.0, 'C'),
    put('BUY', 110, 10.8, 'D'),
  ]),
  // Ratio backspreads: 1 short nearer the money, 2 long further out.
  entry('call-ratio-backspread', 'Call Ratio Backspread', 'ADVANCED', 'ratioSpreads', 'BULLISH', [
    call('SELL', 100, 4.2, 'A'),
    call('BUY', 105, 2.0, 'B', 2),
  ]),
  // Broken-wing butterflies: 1 / −2 / 1 with unequal wings (5 and 10). The long version is opened for a
  // small credit with no risk on the side of the narrow wing; the "inverse" version is the short one.
  entry('put-broken-wing', 'Put Broken Wing', 'ADVANCED', 'ratioSpreads', 'BULLISH', [
    put('BUY', 95, 2.5, 'A'),
    put('SELL', 105, 7.0, 'B', 2),
    put('BUY', 110, 10.8, 'C'),
  ]),
  entry('inverse-call-broken-wing', 'Inverse Call Broken Wing', 'ADVANCED', 'ratioSpreads', 'BULLISH', [
    call('SELL', 90, 11.5, 'A'),
    call('BUY', 95, 7.5, 'B', 2),
    call('SELL', 105, 2.0, 'C'),
  ]),
  entry('put-ratio-backspread', 'Put Ratio Backspread', 'ADVANCED', 'ratioSpreads', 'BEARISH', [
    put('BUY', 95, 2.5, 'A', 2),
    put('SELL', 100, 4.2, 'B'),
  ]),
  entry('call-broken-wing', 'Call Broken Wing', 'ADVANCED', 'ratioSpreads', 'BEARISH', [
    call('BUY', 90, 11.5, 'A'),
    call('SELL', 95, 7.5, 'B', 2),
    call('BUY', 105, 2.0, 'C'),
  ]),
  entry('inverse-put-broken-wing', 'Inverse Put Broken Wing', 'ADVANCED', 'ratioSpreads', 'BEARISH', [
    put('SELL', 95, 2.5, 'A'),
    put('BUY', 105, 7.0, 'B', 2),
    put('SELL', 110, 10.8, 'C'),
  ]),
  entry('covered-short-straddle', 'Covered Short Straddle', 'ADVANCED', 'income', 'INCOME', [
    stock('BUY'),
    put('SELL', 100, 4.2, 'A'),
    call('SELL', 100, 4.2, 'A'),
  ]),
  entry('covered-short-strangle', 'Covered Short Strangle', 'ADVANCED', 'income', 'INCOME', [
    stock('BUY'),
    put('SELL', 95, 2.5, 'A'),
    call('SELL', 105, 2.0, 'B'),
  ]),
  entry('short-call-condor', 'Short Call Condor', 'ADVANCED', 'directional', 'VOLATILITY', [
    call('SELL', 90, 11.5, 'A'),
    call('BUY', 95, 7.5, 'B'),
    call('BUY', 105, 2.0, 'C'),
    call('SELL', 110, 0.8, 'D'),
  ]),
  entry('short-put-condor', 'Short Put Condor', 'ADVANCED', 'directional', 'VOLATILITY', [
    put('SELL', 90, 1.5, 'A'),
    put('BUY', 95, 2.5, 'B'),
    put('BUY', 105, 7.0, 'C'),
    put('SELL', 110, 10.8, 'D'),
  ]),
  // Ladders: 1:1:1 on three strikes.
  entry('bull-call-ladder', 'Bull Call Ladder', 'ADVANCED', 'ladders', 'BULLISH', [
    call('BUY', 100, 4.2, 'A'),
    call('SELL', 105, 2.0, 'B'),
    call('SELL', 110, 0.8, 'C'),
  ]),
  entry('bear-call-ladder', 'Bear Call Ladder', 'ADVANCED', 'ladders', 'VOLATILITY', [
    call('SELL', 100, 4.2, 'A'),
    call('BUY', 105, 2.0, 'B'),
    call('BUY', 110, 0.8, 'C'),
  ]),
  entry('bull-put-ladder', 'Bull Put Ladder', 'ADVANCED', 'ladders', 'VOLATILITY', [
    put('BUY', 90, 1.5, 'A'),
    put('BUY', 95, 2.5, 'B'),
    put('SELL', 100, 4.2, 'C'),
  ]),
  entry('bear-put-ladder', 'Bear Put Ladder', 'ADVANCED', 'ladders', 'BEARISH', [
    put('SELL', 90, 1.5, 'A'),
    put('SELL', 95, 2.5, 'B'),
    put('BUY', 100, 4.2, 'C'),
  ]),
  // Jade lizard: total credit (3.20) ≥ call-spread width (2.50), so no risk above the call spread.
  entry('jade-lizard', 'Jade Lizard', 'ADVANCED', 'other', 'BULLISH', [
    put('SELL', 95, 2.5, 'A'),
    call('SELL', 105, 2.0, 'B'),
    call('BUY', 107.5, 1.3, 'C'),
  ]),
  // Reverse jade lizard: total credit (3.55) ≥ put-spread width (2.50), so no risk below the put spread.
  entry('reverse-jade-lizard', 'Reverse Jade Lizard', 'ADVANCED', 'other', 'BEARISH', [
    put('BUY', 92.5, 1.95, 'A'),
    put('SELL', 95, 2.5, 'B'),
    call('SELL', 102.5, 3.0, 'C'),
  ]),

  // ── EXPERT ──────────────────────────────────────────────────────────────────────────────
  entry('call-ratio-spread', 'Call Ratio Spread', 'EXPERT', 'ratioSpreads', 'BULLISH', [call('BUY', 100, 4.2, 'A'), call('SELL', 105, 2.0, 'B', 2)]),
  entry('put-ratio-spread', 'Put Ratio Spread', 'EXPERT', 'ratioSpreads', 'BEARISH', [put('SELL', 95, 2.5, 'A', 2), put('BUY', 100, 4.2, 'B')]),
  entry('long-synthetic-future', 'Long Synthetic Future', 'EXPERT', 'synthetic', 'BULLISH', [call('BUY', 100, 4.2, 'A'), put('SELL', 100, 4.2, 'A')]),
  entry('short-synthetic-future', 'Short Synthetic Future', 'EXPERT', 'synthetic', 'BEARISH', [call('SELL', 100, 4.2, 'A'), put('BUY', 100, 4.2, 'A')]),
  entry('synthetic-put', 'Synthetic Put', 'EXPERT', 'synthetic', 'BEARISH', [stock('SELL'), call('BUY', 100, 4.2, 'A')]),
  entry('long-combo', 'Long Combo', 'EXPERT', 'arbitrage', 'BULLISH', [put('SELL', 95, 2.5, 'A'), call('BUY', 105, 2.0, 'B')]),
  entry('short-combo', 'Short Combo', 'EXPERT', 'arbitrage', 'BEARISH', [put('BUY', 95, 2.5, 'A'), call('SELL', 105, 2.0, 'B')]),
  entry('strip', 'Strip', 'EXPERT', 'other', 'BEARISH', [call('BUY', 100, 4.2, 'A'), put('BUY', 100, 4.2, 'A', 2)]),
  entry('strap', 'Strap', 'EXPERT', 'other', 'BULLISH', [put('BUY', 100, 4.2, 'A'), call('BUY', 100, 4.2, 'A', 2)]),
  // Guts: both options in the money (call strike below the put strike).
  entry('guts', 'Guts', 'EXPERT', 'other', 'VOLATILITY', [call('BUY', 95, 7.5, 'A'), put('BUY', 105, 7.0, 'B')]),
  entry('short-guts', 'Short Guts', 'EXPERT', 'other', 'NEUTRAL', [call('SELL', 95, 7.5, 'A'), put('SELL', 105, 7.0, 'B')]),
  entry('double-diagonal', 'Double Diagonal', 'EXPERT', 'other', 'NEUTRAL', [
    put('BUY', 90, 2.6, 'A', 1, 'FAR'),
    put('SELL', 95, 2.5, 'B'),
    call('SELL', 105, 2.0, 'C'),
    call('BUY', 110, 2.2, 'D', 1, 'FAR'),
  ]),
];

export const catalogByKey: ReadonlyMap<string, CatalogStrategy> = new Map(STRATEGY_CATALOG.map((s) => [s.key, s]));

/**
 * Profit or loss at the NEAR expiry for one unit of the example (per share × 100 per contract),
 * at underlying price `price`. Returns null when the strategy has legs with different expiries
 * (calendar and diagonal spreads), whose value at the near expiry needs a pricing model.
 */
export function payoffAtExpiry(s: CatalogStrategy, price: number): number | null {
  if (s.legs.some((l) => (l.expiry ?? 'NEAR') === 'FAR')) return null;
  let total = 0;
  for (const l of s.legs) {
    const sign = l.side === 'BUY' ? 1 : -1;
    const value = l.kind === 'STOCK' ? price : l.kind === 'CALL' ? Math.max(0, price - (l.strike ?? 0)) : Math.max(0, (l.strike ?? 0) - price);
    total += sign * l.qty * 100 * (value - l.premium);
  }
  return total;
}

export interface PayoffCurve {
  points: { price: number; pl: number }[];
  strikes: { price: number; label: string }[];
  breakevens: number[];
}

const EPS = 1e-7;

/** Distinct strikes, ascending: the only places where the expiry payoff changes slope. */
function kinks(s: CatalogStrategy): number[] {
  return [...new Set(s.legs.filter((l) => l.strike !== undefined).map((l) => l.strike!))].sort((a, b) => a - b);
}

function round6(x: number): number {
  return Math.round(x * 1e6) / 1e6 + 0; // + 0 turns −0 into 0
}

/** Exact breakevens of a single-expiry strategy: the payoff is linear between strikes, so solve per segment. */
function breakevensOf(s: CatalogStrategy): number[] {
  const f = (x: number): number => payoffAtExpiry(s, x)!;
  const ks = kinks(s);
  const xs = [0, ...ks];
  const out: number[] = [];
  const push = (x: number): void => {
    const r = round6(x);
    if (r > 0 && !out.some((o) => Math.abs(o - r) < 1e-6)) out.push(r);
  };
  for (let i = 0; i < xs.length; i++) {
    const a = xs[i]!;
    const ya = f(a);
    if (Math.abs(ya) < EPS) {
      push(a);
      continue;
    }
    if (i + 1 < xs.length) {
      const b = xs[i + 1]!;
      const yb = f(b);
      if (Math.abs(yb) >= EPS && Math.sign(ya) !== Math.sign(yb)) push(a + ((b - a) * ya) / (ya - yb));
    } else {
      // Ray above the highest strike (or above 0 when there are none): linear with this slope.
      const slope = f(a + 1) - ya;
      if (Math.abs(slope) > EPS) {
        const root = a - ya / slope;
        if (root > a) push(root);
      }
    }
  }
  return out.sort((a, b) => a - b);
}

/** Points for the diagram (null for multi-expiry strategies). The range shows every strike and breakeven. */
export function payoffCurve(s: CatalogStrategy): PayoffCurve | null {
  if (payoffAtExpiry(s, s.spot) === null) return null;
  const ks = kinks(s);
  const breakevens = breakevensOf(s);
  const anchors = [s.spot, ...ks, ...breakevens];
  const lo0 = Math.min(...anchors);
  const hi0 = Math.max(...anchors);
  const pad = Math.max((hi0 - lo0) * 0.25, s.spot * 0.1);
  const lo = Math.max(0, lo0 - pad);
  const hi = hi0 + pad;
  const STEPS = 120;
  const xs: number[] = [];
  for (let i = 0; i <= STEPS; i++) xs.push(lo + ((hi - lo) * i) / STEPS);
  // Exact corners and zero crossings, so the drawn line passes through them.
  xs.push(...ks, ...breakevens);
  xs.sort((a, b) => a - b);
  const points: { price: number; pl: number }[] = [];
  for (const x of xs) {
    if (points.length > 0 && Math.abs(points[points.length - 1]!.price - x) < 1e-9) continue;
    // Rounded so float residue (e.g. −1e-12 at a breakeven) does not show up as a sign change.
    points.push({ price: x, pl: round6(payoffAtExpiry(s, x)!) });
  }
  const strikes: { price: number; label: string }[] = [];
  for (const l of s.legs) {
    if (l.strike === undefined || !l.label) continue;
    if (strikes.some((k) => k.price === l.strike)) continue;
    strikes.push({ price: l.strike, label: l.label });
  }
  strikes.sort((a, b) => a.price - b.price);
  return { points, strikes, breakevens };
}

/**
 * LIMITED: bounded by the structure. LARGE: bounded only because the price cannot fall below 0 (the
 * payoff still changes below the lowest strike, e.g. a short put's loss or a long put's profit).
 * UNLIMITED: keeps growing as the price rises above the highest strike.
 */
export type Bound = 'LIMITED' | 'LARGE' | 'UNLIMITED';

/** Payoff slopes (per $1 of underlying) below the lowest strike and above the highest one. */
function tailSlopes(s: CatalogStrategy): { down: number; up: number } {
  const f = (x: number): number => payoffAtExpiry(s, x)!;
  const ks = kinks(s);
  const low = ks.length > 0 ? ks[0]! : s.spot;
  const high = Math.max(s.spot, ...ks);
  return { down: (f(low) - f(0)) / low, up: f(high + 1) - f(high) };
}

/** Whether profit and loss are bounded; see Bound. Never returns null now (the type is kept for the contract). */
export function riskProfile(s: CatalogStrategy): { maxProfit: Bound; maxLoss: Bound } | null {
  // Multi-expiry entries (calendar, diagonal, double diagonal): as constructed here (long leg at least as
  // far out, net debit) the loss is bounded by the debit and the profit by the spread's value at the near
  // expiry, so both are LIMITED even though the exact amounts need a pricing model.
  if (payoffAtExpiry(s, s.spot) === null) return { maxProfit: 'LIMITED', maxLoss: 'LIMITED' };
  const { down, up } = tailSlopes(s);
  return {
    // A falling price adds profit when the downside slope is negative.
    maxProfit: up > EPS ? 'UNLIMITED' : down < -EPS ? 'LARGE' : 'LIMITED',
    maxLoss: up < -EPS ? 'UNLIMITED' : down > EPS ? 'LARGE' : 'LIMITED',
  };
}

/**
 * Best and worst P/L at expiry over prices [0, ∞), per the example (in $, one unit). maxProfit is the
 * highest P/L and maxLoss the lowest (signed: negative when the position can lose); null = unlimited.
 * The payoff is piecewise linear, so the extremes are at price 0 or at a strike (or unbounded above).
 * Null for multi-expiry entries.
 */
export function payoffExtremes(s: CatalogStrategy): { maxProfit: number | null; maxLoss: number | null } | null {
  if (payoffAtExpiry(s, s.spot) === null) return null;
  const values = [0, ...kinks(s)].map((x) => payoffAtExpiry(s, x)!);
  const { up } = tailSlopes(s);
  return {
    maxProfit: up > EPS ? null : round6(Math.max(...values)),
    maxLoss: up < -EPS ? null : round6(Math.min(...values)),
  };
}
