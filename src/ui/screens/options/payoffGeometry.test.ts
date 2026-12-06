import { describe, expect, it } from 'vitest';
import { boxForWidth, crossings, DEFAULT_BOX, mergeStrikes, NARROW_BOX, niceTicks, payoffGeometry, type PayoffBox } from './payoffGeometry';

const box: PayoffBox = { width: 200, height: 120, pad: { top: 10, right: 10, bottom: 10, left: 10 }, font: 10, xTickCount: 5 };
// Long call, strike 100, premium 4 (per contract: −400 below 100, then +100 per $1).
const longCall = {
  points: [60, 80, 100, 120, 140].map((price) => ({ price, pl: Math.max(0, price - 100) * 100 - 400 })),
  strikes: [{ price: 100, label: 'A' }],
  breakevens: [] as number[],
};

describe('payoffGeometry', () => {
  it('maps the price range to the inner width and P/L (with zero and a margin) to the inner height', () => {
    const g = payoffGeometry(longCall, box);
    expect(g.minPrice).toBe(60);
    expect(g.maxPrice).toBe(140);
    expect(g.x(60)).toBe(10);
    expect(g.x(140)).toBe(190);
    expect(g.x(100)).toBe(100);
    // P/L from −400 to 3600, plus 8 % of the span on each side.
    expect(g.minPl).toBeCloseTo(-400 - 320);
    expect(g.maxPl).toBeCloseTo(3600 + 320);
    expect(g.y(g.maxPl)).toBe(10);
    expect(g.y(g.minPl)).toBe(110);
    // Higher P/L is higher up.
    expect(g.y(1000)).toBeLessThan(g.y(0));
    expect(g.zeroY).toBe(g.y(0));
  });

  it('builds the curve path and the area closed along the zero line', () => {
    const g = payoffGeometry(longCall, box);
    expect(g.line.startsWith(`M${g.x(60)},${g.y(-400)} L${g.x(80)},${g.y(-400)}`)).toBe(true);
    expect(g.line.split(' ')).toHaveLength(5);
    expect(g.area.startsWith(`M10,${g.zeroY} L10,${g.y(-400)}`)).toBe(true);
    expect(g.area.endsWith(`L190,${g.zeroY} Z`)).toBe(true);
  });

  it('places strikes, computes breakevens when the curve has none, and keeps only those in range', () => {
    const g = payoffGeometry(longCall, box);
    expect(g.strikes).toEqual([{ price: 100, label: 'A', x: 100 }]);
    expect(g.breakevens.map((b) => b.price)).toEqual([104]);
    expect(g.breakevens[0]!.x).toBe(g.x(104));
    const given = payoffGeometry({ ...longCall, breakevens: [104, 500], strikes: [{ price: 300, label: 'Z' }] }, box);
    expect(given.breakevens.map((b) => b.price)).toEqual([104]);
    expect(given.strikes).toEqual([]);
  });

  it('gives a flat zero curve a visible range', () => {
    const g = payoffGeometry({ points: [{ price: 1, pl: 0 }, { price: 2, pl: 0 }], strikes: [], breakevens: [] }, box);
    expect(g.maxPl).toBeGreaterThan(0);
    expect(g.minPl).toBeLessThan(0);
    expect(Number.isFinite(g.zeroY)).toBe(true);
  });

  it('has ticks inside the ranges', () => {
    const g = payoffGeometry(longCall, box);
    expect(g.xTicks.map((t) => t.value)).toEqual([60, 80, 100, 120, 140]);
    for (const t of g.yTicks) {
      expect(t.value).toBeGreaterThanOrEqual(g.minPl);
      expect(t.value).toBeLessThanOrEqual(g.maxPl);
    }
    expect(g.yTicks.map((t) => t.value)).toContain(0);
  });
});

describe('helpers', () => {
  it('niceTicks picks round steps', () => {
    expect(niceTicks(0, 10, 5)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(niceTicks(-720, 3920, 4)).toEqual([0, 1000, 2000, 3000]);
    expect(niceTicks(5, 5)).toEqual([5]);
  });

  it('finds every zero crossing (short strangle shape: two breakevens)', () => {
    const pts = [80, 90, 100, 110, 120].map((price) => ({ price, pl: 500 - Math.abs(price - 100) * 100 }));
    expect(crossings(pts)).toEqual([95, 105]);
    expect(crossings([{ price: 1, pl: 1 }, { price: 2, pl: 2 }])).toEqual([]);
  });

  it('merges legs at the same strike into one marker', () => {
    expect(mergeStrikes([{ price: 100, label: 'A' }, { price: 90, label: 'B' }, { price: 100, label: 'A' }, { price: 100, label: 'C' }])).toEqual([
      { price: 90, label: 'B' },
      { price: 100, label: 'A/C' },
    ]);
  });
});

describe('readability', () => {
  it('uses a narrower viewBox (so larger text on screen) below 400 px', () => {
    expect(boxForWidth(360)).toBe(NARROW_BOX);
    expect(boxForWidth(399)).toBe(NARROW_BOX);
    expect(boxForWidth(400)).toBe(DEFAULT_BOX);
    expect(boxForWidth(0)).toBe(DEFAULT_BOX); // not measured yet
    // Rendered at its own width, the narrow box's text is at least as large as the default's.
    expect((NARROW_BOX.font * 360) / NARROW_BOX.width).toBeGreaterThan((DEFAULT_BOX.font * 360) / DEFAULT_BOX.width);
  });

  it('always labels the best and worst P/L shown, dropping ticks that would collide', () => {
    const g = payoffGeometry(longCall, DEFAULT_BOX);
    const extremes = g.yLabels.filter((l) => l.extreme).map((l) => l.value);
    expect(extremes.sort((a, b) => a - b)).toEqual([-400, 3600]);
    for (const l of g.yLabels.filter((x) => x.extreme)) expect(l.pos).toBe(g.y(l.value));
    const sorted = [...g.yLabels].sort((a, b) => a.pos - b.pos);
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i]!.extreme || sorted[i - 1]!.extreme) expect(sorted[i]!.pos - sorted[i - 1]!.pos).toBeGreaterThanOrEqual(DEFAULT_BOX.font * 1.3);
    }
    // A flat zero curve has no extreme labels.
    expect(payoffGeometry({ points: [{ price: 1, pl: 0 }, { price: 2, pl: 0 }], strikes: [], breakevens: [] }, box).yLabels.some((l) => l.extreme)).toBe(false);
  });

  it('keeps breakeven labels inside the plot, above the x-axis labels and below the strike labels', () => {
    for (const b of [DEFAULT_BOX, NARROW_BOX]) {
      const bottom = b.height - b.pad.bottom;
      // Zero line near the bottom (mostly profit): label goes above it.
      const g1 = payoffGeometry(longCall, b);
      expect(g1.breakevens[0]!.labelY).toBeLessThan(bottom);
      expect(g1.breakevens[0]!.labelY).toBeLessThan(g1.zeroY);
      // Zero line near the top (mostly loss): label goes below it, still above the bottom edge.
      const shortCall = { ...longCall, points: longCall.points.map((p) => ({ price: p.price, pl: -p.pl })) };
      const g2 = payoffGeometry(shortCall, b);
      expect(g2.breakevens[0]!.labelY).toBeGreaterThan(g2.zeroY);
      expect(g2.breakevens[0]!.labelY).toBeLessThan(bottom);
      expect(g2.breakevens[0]!.labelY - b.font).toBeGreaterThan(b.pad.top);
    }
  });
});
