import { describe, expect, it } from 'vitest';
import en from '../ui/i18n/locales/en/strategyCatalog.json';
import he from '../ui/i18n/locales/he/strategyCatalog.json';
import {
  STRATEGY_CATALOG,
  STRATEGY_GROUPS,
  STRATEGY_LEVELS,
  catalogByKey,
  payoffAtExpiry,
  payoffCurve,
  payoffExtremes,
  riskProfile,
  type Bound,
  type CatalogStrategy,
} from './strategyCatalog';

type Texts = { strategy: Record<string, { summary: string; legs: string }>; group: Record<string, string> };
const TEXTS: Record<'he' | 'en', Texts> = { he: he as Texts, en: en as Texts };
const BIASES = ['BULLISH', 'BEARISH', 'NEUTRAL', 'VOLATILITY', 'INCOME'];
const MULTI_EXPIRY = ['calendar-call-spread', 'calendar-put-spread', 'diagonal-call-spread', 'diagonal-put-spread', 'double-diagonal'];

function get(key: string): CatalogStrategy {
  const s = catalogByKey.get(key);
  if (!s) throw new Error(`missing ${key}`);
  return s;
}
const pl = (key: string, price: number): number => payoffAtExpiry(get(key), price)!;
/** Net premium received (positive) or paid (negative), per contract. */
const netCredit = (s: CatalogStrategy): number =>
  s.legs.filter((l) => l.kind !== 'STOCK').reduce((t, l) => t + (l.side === 'SELL' ? 1 : -1) * l.qty * l.premium * 100, 0);

function keyPaths(o: unknown, prefix = ''): string[] {
  if (typeof o !== 'object' || o === null) return [prefix];
  return Object.entries(o).flatMap(([k, v]) => keyPaths(v, prefix ? `${prefix}.${k}` : k));
}

describe('catalogue structure', () => {
  it('has the 58 entries, with unique kebab-case keys', () => {
    expect(STRATEGY_CATALOG).toHaveLength(58);
    expect(new Set(STRATEGY_CATALOG.map((s) => s.key)).size).toBe(STRATEGY_CATALOG.length);
    for (const s of STRATEGY_CATALOG) expect(s.key).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(catalogByKey.size).toBe(STRATEGY_CATALOG.length);
  });

  it('uses valid levels, groups and biases, in level and group order', () => {
    let last = -1;
    for (const s of STRATEGY_CATALOG) {
      expect(STRATEGY_LEVELS).toContain(s.level);
      expect(BIASES).toContain(s.bias);
      expect(STRATEGY_GROUPS[s.level]).toContain(s.group);
      const rank = STRATEGY_LEVELS.indexOf(s.level) * 100 + STRATEGY_GROUPS[s.level].indexOf(s.group);
      expect(rank, s.key).toBeGreaterThanOrEqual(last);
      last = rank;
    }
    for (const level of STRATEGY_LEVELS)
      for (const g of STRATEGY_GROUPS[level]) expect(STRATEGY_CATALOG.some((s) => s.level === level && s.group === g), `${level}/${g}`).toBe(true);
  });

  it('has legs consistent with the strike labels', () => {
    for (const s of STRATEGY_CATALOG) {
      expect(s.spot).toBe(100);
      const opts = s.legs.filter((l) => l.kind !== 'STOCK');
      for (const l of s.legs) {
        expect(l.qty, s.key).toBeGreaterThan(0);
        expect(l.premium, s.key).toBeGreaterThan(0);
        if (l.kind === 'STOCK') expect(l.strike, s.key).toBeUndefined();
        else expect(l.strike !== undefined && !!l.label, s.key).toBe(true);
      }
      const sorted = [...opts].sort((a, b) => a.strike! - b.strike!);
      const distinct = [...new Set(sorted.map((l) => l.strike!))];
      for (const l of sorted) expect(l.label, s.key).toBe(String.fromCharCode(65 + distinct.indexOf(l.strike!)));
    }
  });

  it('marks far legs only on calendar and diagonal spreads', () => {
    for (const s of STRATEGY_CATALOG) expect(s.legs.some((l) => l.expiry === 'FAR'), s.key).toBe(MULTI_EXPIRY.includes(s.key));
  });
});

describe('texts', () => {
  it('he and en have identical key sets', () => {
    expect(keyPaths(he).sort()).toEqual(keyPaths(en).sort());
  });

  it('every entry and group has a summary and a legs line in both languages', () => {
    for (const lang of ['he', 'en'] as const) {
      const t = TEXTS[lang];
      expect(Object.keys(t.strategy).sort()).toEqual(STRATEGY_CATALOG.map((s) => s.key).sort());
      for (const s of STRATEGY_CATALOG) {
        expect(t.strategy[s.key]?.summary.length ?? 0, `${lang} ${s.key}`).toBeGreaterThan(80);
        expect(t.strategy[s.key]?.legs.length ?? 0, `${lang} ${s.key}`).toBeGreaterThan(5);
      }
      for (const g of new Set(Object.values(STRATEGY_GROUPS).flat())) expect(t.group[g], `${lang} ${g}`).toBeTruthy();
    }
  });

  it('the strike letters in each legs line are exactly the entry leg labels', () => {
    for (const lang of ['he', 'en'] as const) {
      for (const s of STRATEGY_CATALOG) {
        const text = TEXTS[lang].strategy[s.key]!.legs;
        const inText = [...new Set(text.match(/(?<![A-Za-z])[A-Z](?![A-Za-z])/g) ?? [])].sort();
        const labels = [...new Set(s.legs.map((l) => l.label).filter((l): l is string => !!l))].sort();
        expect(inText, `${lang} ${s.key}: ${text}`).toEqual(labels);
      }
    }
  });

  it('has texts for every risk bound', () => {
    for (const lang of ['he', 'en'] as const) {
      const risk = (lang === 'he' ? he : en).risk as Record<string, string>;
      for (const k of ['limitedProfit', 'largeProfit', 'unlimitedProfit', 'limitedLoss', 'largeLoss', 'unlimitedLoss']) expect(risk[k], `${lang} ${k}`).toBeTruthy();
    }
  });
});

describe('payoff and risk', () => {
  const EXPECTED: Record<string, { profit: Bound; loss: Bound; be: number[] }> = {
    'long-call': { profit: 'UNLIMITED', loss: 'LIMITED', be: [104.2] },
    'long-put': { profit: 'LARGE', loss: 'LIMITED', be: [95.8] },
    'covered-call': { profit: 'LIMITED', loss: 'LARGE', be: [98] },
    'cash-secured-put': { profit: 'LIMITED', loss: 'LARGE', be: [92.5] },
    'protective-put': { profit: 'UNLIMITED', loss: 'LIMITED', be: [102.5] },
    'bull-put-spread': { profit: 'LIMITED', loss: 'LIMITED', be: [94] },
    'bear-call-spread': { profit: 'LIMITED', loss: 'LIMITED', be: [106.2] },
    'iron-butterfly': { profit: 'LIMITED', loss: 'LIMITED', be: [93.9, 106.1] },
    'iron-condor': { profit: 'LIMITED', loss: 'LIMITED', be: [92.8, 107.2] },
    'long-put-butterfly': { profit: 'LIMITED', loss: 'LIMITED', be: [96.1, 103.9] },
    'long-call-butterfly': { profit: 'LIMITED', loss: 'LIMITED', be: [96.1, 103.9] },
    'bull-call-spread': { profit: 'LIMITED', loss: 'LIMITED', be: [102.2] },
    'bear-put-spread': { profit: 'LIMITED', loss: 'LIMITED', be: [98.3] },
    'inverse-iron-butterfly': { profit: 'LIMITED', loss: 'LIMITED', be: [93.9, 106.1] },
    'inverse-iron-condor': { profit: 'LIMITED', loss: 'LIMITED', be: [92.8, 107.2] },
    'short-put-butterfly': { profit: 'LIMITED', loss: 'LIMITED', be: [96.1, 103.9] },
    'short-call-butterfly': { profit: 'LIMITED', loss: 'LIMITED', be: [96.1, 103.9] },
    straddle: { profit: 'UNLIMITED', loss: 'LIMITED', be: [91.6, 108.4] },
    strangle: { profit: 'UNLIMITED', loss: 'LIMITED', be: [90.5, 109.5] },
    collar: { profit: 'LIMITED', loss: 'LIMITED', be: [100.5] },
    'short-put': { profit: 'LIMITED', loss: 'LARGE', be: [92.5] },
    'short-call': { profit: 'LIMITED', loss: 'UNLIMITED', be: [107] },
    'short-straddle': { profit: 'LIMITED', loss: 'UNLIMITED', be: [91.6, 108.4] },
    'short-strangle': { profit: 'LIMITED', loss: 'UNLIMITED', be: [90.5, 109.5] },
    'long-call-condor': { profit: 'LIMITED', loss: 'LIMITED', be: [92.8, 107.2] },
    'long-put-condor': { profit: 'LIMITED', loss: 'LIMITED', be: [92.8, 107.2] },
    'call-ratio-backspread': { profit: 'UNLIMITED', loss: 'LIMITED', be: [100.2, 109.8] },
    'put-broken-wing': { profit: 'LIMITED', loss: 'LIMITED', be: [99.3] },
    'inverse-call-broken-wing': { profit: 'LIMITED', loss: 'LIMITED', be: [101.5] },
    'put-ratio-backspread': { profit: 'LARGE', loss: 'LIMITED', be: [89.2] },
    'call-broken-wing': { profit: 'LIMITED', loss: 'LIMITED', be: [101.5] },
    'inverse-put-broken-wing': { profit: 'LIMITED', loss: 'LIMITED', be: [99.3] },
    'covered-short-straddle': { profit: 'LIMITED', loss: 'LARGE', be: [95.8] },
    'covered-short-strangle': { profit: 'LIMITED', loss: 'LARGE', be: [95.5] },
    'short-call-condor': { profit: 'LIMITED', loss: 'LIMITED', be: [92.8, 107.2] },
    'short-put-condor': { profit: 'LIMITED', loss: 'LIMITED', be: [92.8, 107.2] },
    'bull-call-ladder': { profit: 'LIMITED', loss: 'UNLIMITED', be: [101.4, 113.6] },
    'bear-call-ladder': { profit: 'UNLIMITED', loss: 'LIMITED', be: [101.4, 113.6] },
    'bull-put-ladder': { profit: 'LARGE', loss: 'LIMITED', be: [85.2, 99.8] },
    'bear-put-ladder': { profit: 'LIMITED', loss: 'LARGE', be: [85.2, 99.8] },
    'jade-lizard': { profit: 'LIMITED', loss: 'LARGE', be: [91.8] },
    'reverse-jade-lizard': { profit: 'LIMITED', loss: 'UNLIMITED', be: [106.05] },
    'call-ratio-spread': { profit: 'LIMITED', loss: 'UNLIMITED', be: [100.2, 109.8] },
    'put-ratio-spread': { profit: 'LIMITED', loss: 'LARGE', be: [89.2] },
    'long-synthetic-future': { profit: 'UNLIMITED', loss: 'LARGE', be: [100] },
    'short-synthetic-future': { profit: 'LARGE', loss: 'UNLIMITED', be: [100] },
    'synthetic-put': { profit: 'LARGE', loss: 'LIMITED', be: [95.8] },
    'long-combo': { profit: 'UNLIMITED', loss: 'LARGE', be: [94.5] },
    'short-combo': { profit: 'LARGE', loss: 'UNLIMITED', be: [94.5] },
    strip: { profit: 'UNLIMITED', loss: 'LIMITED', be: [93.7, 112.6] },
    strap: { profit: 'UNLIMITED', loss: 'LIMITED', be: [87.4, 106.3] },
    guts: { profit: 'UNLIMITED', loss: 'LIMITED', be: [90.5, 109.5] },
    'short-guts': { profit: 'LIMITED', loss: 'UNLIMITED', be: [90.5, 109.5] },
  };

  it('covers every single-expiry entry', () => {
    expect(Object.keys(EXPECTED).length + MULTI_EXPIRY.length).toBe(STRATEGY_CATALOG.length);
  });

  it.each(Object.entries(EXPECTED))('%s: risk profile and breakevens', (key, exp) => {
    const s = get(key);
    expect(riskProfile(s)).toEqual({ maxProfit: exp.profit, maxLoss: exp.loss });
    const curve = payoffCurve(s)!;
    expect(curve.breakevens.length).toBe(exp.be.length);
    curve.breakevens.forEach((b, i) => expect(b).toBeCloseTo(exp.be[i]!, 6));
  });

  it('breakevens are where the curve crosses zero, and everything is in view', () => {
    for (const s of STRATEGY_CATALOG) {
      const curve = payoffCurve(s);
      if (!curve) continue;
      const f = (x: number): number => payoffAtExpiry(s, x)!;
      for (const b of curve.breakevens) {
        expect(Math.abs(f(b)), s.key).toBeLessThan(0.01);
        expect(f(b - 0.01) * f(b + 0.01), s.key).toBeLessThanOrEqual(0);
      }
      const { points } = curve;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!;
        const b = points[i]!;
        expect(b.price, s.key).toBeGreaterThan(a.price);
        if (a.pl * b.pl < 0) expect(curve.breakevens.some((x) => x >= a.price && x <= b.price), `${s.key} @${a.price}`).toBe(true);
      }
      const lo = points[0]!.price;
      const hi = points[points.length - 1]!.price;
      for (const x of [...curve.strikes.map((k) => k.price), ...curve.breakevens, s.spot]) {
        expect(x, s.key).toBeGreaterThan(lo);
        expect(x, s.key).toBeLessThan(hi);
      }
      expect(curve.strikes.map((k) => k.label)).toEqual([...new Set(s.legs.filter((l) => l.label).map((l) => l.label))].sort());
    }
  });

  it('long call: loss limited to the premium, profit grows without limit', () => {
    expect(pl('long-call', 50)).toBeCloseTo(-420);
    expect(pl('long-call', 300) - pl('long-call', 200)).toBeCloseTo(10000);
  });

  it('short call: loss grows without limit above the strike', () => {
    expect(pl('short-call', 50)).toBeCloseTo(200);
    expect(pl('short-call', 300)).toBeLessThan(pl('short-call', 200));
  });

  it('short put: loss is large but stops at a stock price of zero', () => {
    expect(pl('short-put', 0)).toBeCloseTo(-9250);
  });

  it('covered call: profit capped at strike gain plus premium', () => {
    expect(pl('covered-call', 105)).toBeCloseTo(700);
    expect(pl('covered-call', 500)).toBeCloseTo(700);
  });

  it('iron condor: max profit = net credit between the short strikes, max loss = width − credit', () => {
    const s = get('iron-condor');
    const credit = netCredit(s);
    expect(credit).toBeCloseTo(220);
    for (const x of [95, 100, 105]) expect(pl('iron-condor', x)).toBeCloseTo(credit);
    expect(pl('iron-condor', 50)).toBeCloseTo(credit - 500);
    expect(pl('iron-condor', 200)).toBeCloseTo(credit - 500);
  });

  it('butterflies and condors: max profit at the body equals width − debit', () => {
    expect(pl('long-call-butterfly', 100)).toBeCloseTo(500 + netCredit(get('long-call-butterfly')));
    expect(pl('long-put-butterfly', 100)).toBeCloseTo(500 + netCredit(get('long-put-butterfly')));
    expect(pl('long-call-condor', 100)).toBeCloseTo(500 + netCredit(get('long-call-condor')));
    expect(pl('long-put-condor', 100)).toBeCloseTo(500 + netCredit(get('long-put-condor')));
  });

  it('straddle and strangle: unlimited upside, loss = premium at the strike(s)', () => {
    expect(pl('straddle', 100)).toBeCloseTo(-840);
    expect(pl('strangle', 100)).toBeCloseTo(-450);
  });

  it('jade lizard: credit covers the call-spread width, so no loss far above', () => {
    const s = get('jade-lizard');
    expect(netCredit(s)).toBeGreaterThanOrEqual(250);
    for (const x of [105, 107.5, 150, 1000]) expect(pl('jade-lizard', x)).toBeGreaterThan(0);
  });

  it('reverse jade lizard: credit covers the put-spread width, so no loss far below', () => {
    expect(netCredit(get('reverse-jade-lizard'))).toBeGreaterThanOrEqual(250);
    for (const x of [0, 50, 92.5, 95]) expect(pl('reverse-jade-lizard', x)).toBeGreaterThan(0);
  });

  it('broken wings: no risk on the narrow-wing side, unequal wings', () => {
    expect(pl('put-broken-wing', 500)).toBeGreaterThan(0);
    expect(pl('call-broken-wing', 1)).toBeGreaterThan(0);
    expect(pl('inverse-call-broken-wing', 500)).toBeGreaterThan(0);
    expect(pl('inverse-put-broken-wing', 1)).toBeGreaterThan(0);
    for (const key of ['put-broken-wing', 'call-broken-wing', 'inverse-call-broken-wing', 'inverse-put-broken-wing']) {
      const [a, b, c] = get(key).legs.map((l) => l.strike!);
      expect(b! - a!, key).not.toBe(c! - b!);
      expect(get(key).legs.map((l) => l.qty), key).toEqual([1, 2, 1]);
    }
  });

  it('ladders are 1:1:1 on three strikes', () => {
    for (const key of ['bull-call-ladder', 'bear-call-ladder', 'bull-put-ladder', 'bear-put-ladder']) {
      const legs = get(key).legs;
      expect(legs.map((l) => l.qty)).toEqual([1, 1, 1]);
      expect(new Set(legs.map((l) => l.strike)).size).toBe(3);
    }
  });

  it('synthetic long future moves like 100 shares', () => {
    for (const [x, y] of [[80, 90], [100, 110], [130, 140]] as const) expect(pl('long-synthetic-future', y) - pl('long-synthetic-future', x)).toBeCloseTo(1000);
    expect(pl('short-synthetic-future', 110) - pl('short-synthetic-future', 100)).toBeCloseTo(-1000);
  });

  it('synthetic put matches a long put at the same strike and premium', () => {
    for (const x of [0, 50, 95.8, 100, 120, 300]) expect(pl('synthetic-put', x)).toBeCloseTo(pl('long-put', x));
  });

  it('guts: both options in the money, max loss = premium − strike distance', () => {
    const [c, p] = get('guts').legs;
    expect(c!.kind === 'CALL' && p!.kind === 'PUT' && c!.strike! < 100 && p!.strike! > 100).toBe(true);
    expect(pl('guts', 100)).toBeCloseTo(netCredit(get('guts')) + 1000);
  });

  it('strip is 1 call + 2 puts, strap is 2 calls + 1 put', () => {
    const count = (key: string, kind: 'CALL' | 'PUT'): number => get(key).legs.filter((l) => l.kind === kind).reduce((t, l) => t + l.qty, 0);
    expect([count('strip', 'CALL'), count('strip', 'PUT')]).toEqual([1, 2]);
    expect([count('strap', 'CALL'), count('strap', 'PUT')]).toEqual([2, 1]);
  });

  it('calendar, diagonal and double diagonal spreads have no single-expiry payoff', () => {
    for (const key of MULTI_EXPIRY) {
      expect(payoffAtExpiry(get(key), 100)).toBeNull();
      expect(payoffCurve(get(key))).toBeNull();
      expect(payoffExtremes(get(key))).toBeNull();
      // The debit bounds the loss as constructed.
      expect(riskProfile(get(key))).toEqual({ maxProfit: 'LIMITED', maxLoss: 'LIMITED' });
    }
  });

  it('pins the new bounds for the key families', () => {
    const r = (key: string) => riskProfile(get(key));
    expect(r('short-put')?.maxLoss).toBe('LARGE');
    expect(r('long-put')?.maxProfit).toBe('LARGE');
    expect(r('covered-call')?.maxLoss).toBe('LARGE');
    expect(r('iron-condor')).toEqual({ maxProfit: 'LIMITED', maxLoss: 'LIMITED' });
    expect(r('short-call')?.maxLoss).toBe('UNLIMITED');
    expect(get('protective-put').bias).toBe('BULLISH');
    expect(get('bull-call-ladder').bias).toBe('BULLISH');
    expect(get('bear-put-ladder').bias).toBe('BEARISH');
  });

  it.each([
    ['long-call', null, -420],
    ['long-put', 9580, -420],
    ['short-put', 250, -9250],
    ['short-call', 200, null],
    ['covered-call', 700, -9800],
    ['iron-condor', 220, -280],
    ['jade-lizard', 320, -9180],
    ['call-ratio-backspread', null, -480],
    ['put-broken-wing', 570, -430],
    ['guts', null, -450],
    ['short-straddle', 840, null],
  ] as const)('payoffExtremes(%s) = %s / %s', (key, maxProfit, maxLoss) => {
    expect(payoffExtremes(get(key))).toEqual({ maxProfit, maxLoss });
  });

  it('payoffExtremes agrees with the drawn curve and the risk bounds', () => {
    for (const s of STRATEGY_CATALOG) {
      const ext = payoffExtremes(s);
      const curve = payoffCurve(s);
      const risk = riskProfile(s)!;
      if (!ext || !curve) continue;
      expect(ext.maxProfit === null, s.key).toBe(risk.maxProfit === 'UNLIMITED');
      expect(ext.maxLoss === null, s.key).toBe(risk.maxLoss === 'UNLIMITED');
      for (const p of curve.points) {
        if (ext.maxProfit !== null) expect(p.pl, s.key).toBeLessThanOrEqual(ext.maxProfit + 1e-6);
        if (ext.maxLoss !== null) expect(p.pl, s.key).toBeGreaterThanOrEqual(ext.maxLoss - 1e-6);
      }
    }
  });
});
