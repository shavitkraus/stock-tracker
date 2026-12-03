import { describe, expect, it } from 'vitest';
import type { WatchItem } from '../../../domain/types';
import { defaultWatchFilters, effectiveDirection, filterWatchlist, idParam, pctToAlert } from './watchList';

const today = '2026-12-03';
const securities = new Map([
  [1, { name: 'Apple Inc', ticker: 'AAPL', currentPrice: 200 }],
  [2, { name: 'טבע', ticker: 'TEVA', currentPrice: 5000 }],
  [3, { name: 'No Price', ticker: 'NOP', currentPrice: null }],
]);

let nextId = 1;
const item = (p: Partial<WatchItem>): WatchItem => ({
  id: nextId++,
  securityId: 1,
  addedDate: today,
  alertPrice: null,
  alertDirection: null,
  notes: null,
  ...p,
});

describe('pctToAlert', () => {
  it('is the move from the current price to the alert', () => {
    expect(pctToAlert(220, 200)).toBeCloseTo(10);
    expect(pctToAlert(4500, 5000)).toBeCloseTo(-10);
  });
  it('is null without an alert or a price', () => {
    expect(pctToAlert(null, 200)).toBeNull();
    expect(pctToAlert(100, null)).toBeNull();
    expect(pctToAlert(100, 0)).toBeNull();
  });
});

describe('effectiveDirection', () => {
  it('keeps a stored direction and otherwise picks one from the current price', () => {
    expect(effectiveDirection({ alertPrice: 100, alertDirection: 'ABOVE' }, 200)).toBe('ABOVE');
    // Same rule as watchAlertReached: a missing direction is ABOVE.
    expect(effectiveDirection({ alertPrice: 100, alertDirection: null }, 200)).toBe('ABOVE');
    expect(effectiveDirection({ alertPrice: 300, alertDirection: null }, 200)).toBe('ABOVE');
    expect(effectiveDirection({ alertPrice: null, alertDirection: null }, 200)).toBeNull();
  });
});

describe('filterWatchlist', () => {
  const a = item({ securityId: 1, addedDate: '2026-11-20', notes: 'Earnings in January', alertPrice: 190, alertDirection: 'BELOW' });
  const b = item({ securityId: 2, addedDate: '2026-12-01', alertPrice: 6000, alertDirection: 'ABOVE' });
  const c = item({ securityId: 1, addedDate: '2026-10-01', alertPrice: 150, alertDirection: 'ABOVE' }); // reached
  const d = item({ securityId: 3, addedDate: '2026-12-01', alertPrice: 10 });
  const all = [a, b, c, d];

  it('defaults to the last month, newest first (then by id)', () => {
    const out = filterWatchlist(all, defaultWatchFilters(today), securities);
    expect(out.map((w) => w.id)).toEqual([d.id, b.id, a.id]);
  });

  it('"all dates" includes older items', () => {
    const f = { ...defaultWatchFilters(today), range: { from: null, to: null } };
    expect(filterWatchlist(all, f, securities).map((w) => w.id)).toEqual([d.id, b.id, a.id, c.id]);
  });

  it('searches name or ticker, and notes, case-insensitively', () => {
    const base = { ...defaultWatchFilters(today), range: { from: null, to: null } };
    expect(filterWatchlist(all, { ...base, search: 'aapl' }, securities).map((w) => w.id)).toEqual([a.id, c.id]);
    expect(filterWatchlist(all, { ...base, search: 'טב' }, securities).map((w) => w.id)).toEqual([b.id]);
    expect(filterWatchlist(all, { ...base, notes: 'EARNINGS' }, securities).map((w) => w.id)).toEqual([a.id]);
  });

  it('"alert reached" keeps only reached alerts (never items without a price)', () => {
    const f = { ...defaultWatchFilters(today), range: { from: null, to: null }, reachedOnly: true };
    expect(filterWatchlist(all, f, securities).map((w) => w.id)).toEqual([c.id]);
  });

  it('always keeps the item just saved, even outside the filters', () => {
    const out = filterWatchlist(all, defaultWatchFilters(today), securities, c.id);
    expect(out.map((w) => w.id)).toEqual([d.id, b.id, a.id, c.id]);
  });
});

describe('idParam', () => {
  it('accepts positive integers only', () => {
    expect(idParam('12')).toBe(12);
    expect(idParam(null)).toBeNull();
    expect(idParam('0')).toBeNull();
    expect(idParam('x1')).toBeNull();
    expect(idParam('-3')).toBeNull();
  });
});
