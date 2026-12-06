// Geometry of the payoff diagram (P/L at expiry against the underlying price): scales, the curve
// path, the area between the curve and the zero line, and the positions of strikes, breakevens
// and axis ticks. Pure, so it is tested without the UI; PayoffDiagram.tsx draws it.

export interface PayoffInput {
  points: readonly { price: number; pl: number }[];
  strikes: readonly { price: number; label: string }[];
  breakevens: readonly number[];
}

export interface PayoffBox {
  width: number;
  height: number;
  /** Space for the axes and their labels. */
  pad: { top: number; right: number; bottom: number; left: number };
  /** Label font size in viewBox units. */
  font: number;
  /** About how many x ticks. */
  xTickCount: number;
}

export const DEFAULT_BOX: PayoffBox = { width: 480, height: 260, pad: { top: 18, right: 16, bottom: 44, left: 64 }, font: 11, xTickCount: 5 };

/**
 * Below about 400 px the diagram is drawn on a narrower viewBox, so the same font size ends up
 * larger on screen (a 480-unit box squeezed to 320 px would shrink 11-unit text to about 7 px).
 */
export const NARROW_BOX: PayoffBox = { width: 340, height: 250, pad: { top: 20, right: 12, bottom: 46, left: 60 }, font: 12, xTickCount: 4 };

export const boxForWidth = (pixels: number): PayoffBox => (pixels > 0 && pixels < 400 ? NARROW_BOX : DEFAULT_BOX);

export interface Tick {
  value: number;
  pos: number;
}

export interface YLabel extends Tick {
  /** The best or worst P/L of the curve shown (always labelled). */
  extreme: boolean;
}

export interface PayoffGeometry {
  box: PayoffBox;
  minPrice: number;
  maxPrice: number;
  minPl: number;
  maxPl: number;
  x(price: number): number;
  y(pl: number): number;
  /** y of P/L 0. */
  zeroY: number;
  /** The curve as an SVG path. */
  line: string;
  /** The curve closed along the zero line: clip it above / below zero to colour profit and loss. */
  area: string;
  strikes: { price: number; label: string; x: number }[];
  /** labelY keeps the label inside the plot (never on the x-axis labels) and clear of the strike labels. */
  breakevens: { price: number; x: number; labelY: number }[];
  xTicks: Tick[];
  /** Grid lines. */
  yTicks: Tick[];
  /** Y-axis labels: the curve's best and worst P/L, plus the ticks that do not collide with them. */
  yLabels: YLabel[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** "Nice" tick values covering [min, max] (about `count` of them). */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!(max > min)) return [min];
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const err = raw / mag;
  const step = mag * (err >= 7.07 ? 10 : err >= 3.16 ? 5 : err >= 1.41 ? 2 : 1);
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(12)));
  return out;
}

/** Prices where the P/L crosses zero, by linear interpolation between the points. */
export function crossings(points: PayoffInput['points']): number[] {
  const out: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (a.pl === 0 && (i === 1 || points[i - 2]!.pl !== 0)) out.push(a.price);
    else if ((a.pl < 0 && b.pl > 0) || (a.pl > 0 && b.pl < 0)) out.push(a.price + ((b.price - a.price) * -a.pl) / (b.pl - a.pl));
  }
  const last = points.at(-1);
  if (last && last.pl === 0 && points.length > 1 && points.at(-2)!.pl !== 0) out.push(last.price);
  return out;
}

/** One marker per strike price: legs at the same strike share it ("A/B" when their labels differ). */
export function mergeStrikes(strikes: PayoffInput['strikes']): { price: number; label: string }[] {
  const byPrice = new Map<number, string[]>();
  for (const s of strikes) {
    const labels = byPrice.get(s.price) ?? [];
    if (!labels.includes(s.label)) labels.push(s.label);
    byPrice.set(s.price, labels);
  }
  return [...byPrice.entries()].sort((a, b) => a[0] - b[0]).map(([price, labels]) => ({ price, label: labels.join('/') }));
}

export function payoffGeometry(input: PayoffInput, box: PayoffBox = DEFAULT_BOX): PayoffGeometry {
  const pts = input.points;
  const prices = pts.map((p) => p.price);
  const pls = pts.map((p) => p.pl);
  const minPrice = prices.length ? Math.min(...prices) : 0;
  const maxPrice = prices.length ? Math.max(...prices) : 1;
  // Always include zero, plus a margin so the curve does not touch the frame.
  let lo = Math.min(0, ...pls);
  let hi = Math.max(0, ...pls);
  if (hi === lo) {
    lo -= 1;
    hi += 1;
  }
  const margin = (hi - lo) * 0.08;
  const minPl = lo - margin;
  const maxPl = hi + margin;

  const { width, height, pad } = box;
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const priceSpan = maxPrice - minPrice || 1;
  const x = (price: number) => r2(pad.left + ((price - minPrice) / priceSpan) * innerW);
  const y = (pl: number) => r2(pad.top + ((maxPl - pl) / (maxPl - minPl)) * innerH);
  const zeroY = y(0);

  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.price)},${y(p.pl)}`).join(' ');
  const area = pts.length ? `M${x(pts[0]!.price)},${zeroY} ${pts.map((p) => `L${x(p.price)},${y(p.pl)}`).join(' ')} L${x(pts.at(-1)!.price)},${zeroY} Z` : '';

  const inRange = (p: number) => p >= minPrice && p <= maxPrice;
  const breakevenPrices = input.breakevens.length ? [...input.breakevens] : crossings(pts);
  const top = pad.top;
  const bottom = height - pad.bottom;
  const font = box.font;
  // Breakeven value: above the zero line, unless that runs into the strike labels at the top;
  // then below it, but never under the plot's bottom edge (where the x-axis labels are).
  const above = zeroY - font * 0.6;
  const below = zeroY + font * 1.4;
  const labelY = r2(above - font >= top + font * 1.2 || below > bottom - 2 ? above : below);

  const yTicks = niceTicks(minPl, maxPl, 4).map((value) => ({ value, pos: y(value) }));
  const extremes = pls.length ? [...new Set([Math.min(...pls), Math.max(...pls)])].filter((v) => v !== 0) : [];
  const extremeLabels: YLabel[] = extremes.map((value) => ({ value, pos: y(value), extreme: true }));
  const yLabels: YLabel[] = [
    ...yTicks.filter((tk) => extremeLabels.every((e) => Math.abs(e.pos - tk.pos) >= font * 1.3)).map((tk) => ({ ...tk, extreme: false })),
    ...extremeLabels,
  ].sort((a, b) => b.value - a.value);

  return {
    box,
    minPrice,
    maxPrice,
    minPl,
    maxPl,
    x,
    y,
    zeroY,
    line,
    area,
    strikes: mergeStrikes(input.strikes)
      .filter((s) => inRange(s.price))
      .map((s) => ({ ...s, x: x(s.price) })),
    breakevens: breakevenPrices.filter(inRange).map((price) => ({ price, x: x(price), labelY })),
    xTicks: niceTicks(minPrice, maxPrice, box.xTickCount).map((value) => ({ value, pos: x(value) })),
    yTicks,
    yLabels,
  };
}
