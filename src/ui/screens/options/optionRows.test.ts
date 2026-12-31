import { beforeEach, describe, expect, it } from 'vitest';
import { mkOption, resetIds } from '../../../test/helpers';
import type { OptionStrategy } from '../../../domain/types';
import { TODAY } from '../../components/filters';
import { defaultOptionFilters, displayState, idParam, matchesOptionFilters, optionRow, optionRows, optionTotals, resolveOptionFilters, strategyRows, type OptionFilters } from './optionRows';

const securities = new Map([
  [1, { id: 1, name: 'Hewlett Packard Enterprise', ticker: 'HPE' }],
  [2, { id: 2, name: 'Nvidia', ticker: 'NVDA' }],
]);
const strategy: OptionStrategy = { id: 7, name: 'Wheel', notes: null, catalogKey: null, direction: null, summary: null, legs: [], visible: true };
const strategies = new Map([[7, strategy]]);
const today = '2026-12-04';

const filters = (p: Partial<OptionFilters> = {}): OptionFilters => ({ ...defaultOptionFilters(), ...p });

beforeEach(resetIds);

describe('cash effect', () => {
  it('a sale brings money in, a purchase takes it out, commission always lowers it; a close adds its own trade', () => {
    const cash = (p: Parameters<typeof mkOption>[0]) => optionRow(mkOption(p), securities, strategies, today).cash.toNumber();
    const sold = { side: 'SELL' as const, quantity: -1, openPrice: 3.5, openCommission: 1.5 };
    expect(cash(sold)).toBe(348.5);
    expect(cash({ side: 'BUY', quantity: 1, openPrice: 3.5, openCommission: 1.5 })).toBe(-351.5);
    expect(cash({ ...sold, closeDate: '2026-12-01', closePrice: 1, closeCommission: 1.5, closeReason: 'CLOSED' })).toBe(247);
  });
});

describe('optionRow', () => {
  it('builds the name, signed total, state and P/L', () => {
    const sold = mkOption({ underlyingSecurityId: 1, side: 'SELL', quantity: -2, openPrice: 1.5, strike: 76, expiryDate: '2026-11-06', optionType: 'CALL', strategyId: 7 });
    const r = optionRow(sold, securities, strategies, today);
    expect(r.name).toBe("HPE Nov06'26 76 C");
    expect(r.total.toNumber()).toBe(-300);
    expect(r.state).toBe('OPEN');
    expect(r.pastExpiry).toBe(true);
    expect(r.realisedPl).toBeNull();
    expect(r.strategy).toBe(strategy);
  });

  it('computes the realised P/L of a closed option net of commissions', () => {
    // Sold at 100, closed at 90 → +10 per unit × 1 × 100, minus 1 + 1 commission.
    const o = mkOption({ side: 'SELL', quantity: -1, openPrice: 1, closePrice: 0.9, closeDate: '2026-11-10', closeReason: 'CLOSED', openCommission: 1, closeCommission: 1 });
    const r = optionRow(o, securities, strategies, today);
    expect(r.state).toBe('CLOSED');
    expect(r.realisedPl!.toNumber()).toBe(8);
    expect(r.commissions.toNumber()).toBe(2);
  });

  it('takes the intrinsic price from a USD underlying, for open options only', () => {
    const o = { optionType: 'CALL' as const, strike: 70, lastPrice: 8 };
    const at = (currency: 'USD' | 'ILA', p: Parameters<typeof mkOption>[0] = {}) =>
      optionRow(mkOption({ ...o, ...p }), new Map([[1, { id: 1, name: 'x', ticker: 'HPE', currency, currentPrice: 76 }]]), strategies, today);
    expect(at('USD').intrinsic?.toNumber()).toBe(6);
    expect(at('USD').extrinsic?.toNumber()).toBe(2);
    expect(at('ILA').intrinsic).toBeNull();
    const closed = at('USD', { closePrice: 1, closeDate: '2026-11-10', closeReason: 'CLOSED' });
    expect([closed.intrinsic, closed.extrinsic]).toEqual([null, null]);
  });

  it('uses ? for a missing underlying', () => {
    expect(optionRow(mkOption({ underlyingSecurityId: 99, expiryDate: '2026-01-16', strike: 5.5, optionType: 'PUT' }), securities, strategies, today).name).toBe(
      "? Jan16'26 5.5 P",
    );
  });
});

describe('matchesOptionFilters', () => {
  const row = (p: Parameters<typeof mkOption>[0]) => optionRow(mkOption(p), securities, strategies, today);

  it('defaults to open options; closed and expired ones have their own choice', () => {
    const open = row({ expiryDate: '2027-01-15' });
    const closed = row({ closePrice: 1, closeDate: '2026-11-10', closeReason: 'CLOSED' });
    const expired = row({ expiryDate: '2026-11-20', closePrice: 0, closeDate: '2026-11-20', closeReason: 'EXPIRED' });
    const shown = (f: OptionFilters) => [open, closed, expired].map((r) => matchesOptionFilters(r, f, today));
    expect(shown(filters())).toEqual([true, false, false]);
    expect(shown(filters({ state: 'CLOSED' }))).toEqual([false, true, false]);
    expect(shown(filters({ state: 'EXPIRED' }))).toEqual([false, false, true]);
    expect(shown(filters({ state: 'ALL' }))).toEqual([true, true, true]);
  });

  it('ignores remembered filters of an older version', () => {
    expect(resolveOptionFilters({ state: 'NOT_EXPIRED', type: 'CALL', side: 'BUY', underlying: 'nv' } as never)).toEqual(filters({ underlying: 'nv' }));
    expect(resolveOptionFilters({ state: 'ALL', action: 'SELL_PUT' })).toEqual(filters({ state: 'ALL', action: 'SELL_PUT' }));
  });

  it('filters by action and underlying name or ticker', () => {
    const put = row({ optionType: 'PUT', side: 'SELL', quantity: -1, underlyingSecurityId: 2 });
    expect(matchesOptionFilters(put, filters({ action: 'SELL_CALL' }), today)).toBe(false);
    expect(matchesOptionFilters(put, filters({ action: 'SELL_PUT' }), today)).toBe(true);
    expect(matchesOptionFilters(put, filters({ action: 'BUY_PUT' }), today)).toBe(false);
    expect(matchesOptionFilters(put, filters({ underlying: 'nvd' }), today)).toBe(true);
    expect(matchesOptionFilters(put, filters({ underlying: 'vidi' }), today)).toBe(true);
    expect(matchesOptionFilters(put, filters({ underlying: 'hpe' }), today)).toBe(false);
  });

  it('filters by expiry range and resolves the "today" marker', () => {
    const r = row({ expiryDate: '2026-12-18' });
    expect(matchesOptionFilters(r, filters({ expiry: { from: '2026-12-01', to: '2026-12-31' } }), today)).toBe(true);
    expect(matchesOptionFilters(r, filters({ expiry: { from: '2026-12-19', to: null } }), today)).toBe(false);
    expect(matchesOptionFilters(r, filters({ expiry: { from: null, to: TODAY } }), today)).toBe(false);
    expect(matchesOptionFilters(r, filters({ expiry: { from: null, to: TODAY } }), '2026-12-18')).toBe(true);
  });
});

describe('optionRows', () => {
  it('keeps the accounts in scope and always the option just saved', () => {
    const a = mkOption({ accountId: 1 });
    const b = mkOption({ accountId: 2 });
    const expired = mkOption({ accountId: 1, expiryDate: '2026-01-16', closePrice: 0, closeDate: '2026-01-16', closeReason: 'EXPIRED' });
    const base = { options: [a, b, expired], securities, strategies, filters: filters(), today: '2026-12-04' };
    expect(optionRows({ ...base, scope: new Set([1]) }).map((r) => r.option.id)).toEqual([a.id]);
    expect(optionRows({ ...base, scope: null }).map((r) => r.option.id)).toEqual([a.id, b.id]);
    expect(optionRows({ ...base, scope: new Set([1]), keepId: expired.id }).map((r) => r.option.id)).toEqual([a.id, expired.id]);
    // An option of an account out of scope is not brought back by keepId.
    expect(optionRows({ ...base, scope: new Set([1]), keepId: b.id }).map((r) => r.option.id)).toEqual([a.id]);
  });
});

describe('optionTotals', () => {
  it('sums the signed premium, commissions and the realised P/L of closed options only', () => {
    const rows = [
      mkOption({ side: 'SELL', quantity: -1, openPrice: 1, closePrice: 1.2, closeDate: '2026-11-10', closeReason: 'CLOSED' }), // −20
      mkOption({ side: 'BUY', quantity: 2, openPrice: 0.5, openCommission: 1.5 }), // open
      mkOption({ side: 'BUY', quantity: 1, openPrice: 1, closePrice: 1.2, closeDate: '2026-11-10', closeReason: 'CLOSED' }), // +20
      mkOption({ side: 'BUY', quantity: 1, openPrice: 0.33, closePrice: 0, closeDate: '2026-11-20', closeReason: 'EXPIRED' }), // −33
    ].map((o) => optionRow(o, securities, strategies, today));
    const tot = optionTotals(rows);
    expect(tot.premium.toNumber()).toBe(-100 + 100 + 100 + 33);
    expect(tot.realisedPl.toNumber()).toBe(-33);
    expect(tot.commissions.toNumber()).toBe(1.5);
    expect(tot.closedCount).toBe(3);
  });

  it('adds the manual-price figures of open options; null when no price was entered', () => {
    const priced = mkOption({ underlyingSecurityId: 1, side: 'SELL', quantity: -1, openPrice: 5, lastPrice: 3, prevPrice: 4, strike: 600, expiryDate: '2027-01-15', optionType: 'PUT' });
    const unpriced = mkOption({ quantity: 1, openPrice: 1 });
    const closed = mkOption({ quantity: 1, openPrice: 1, lastPrice: 9, prevPrice: 8, closePrice: 2, closeDate: '2026-11-10', closeReason: 'CLOSED' });
    const [a, b, c] = [priced, unpriced, closed].map((o) => optionRow(o, securities, strategies, today));
    expect(a!.brokerName).toBe("HPE Jan15'27 600 Put");
    expect([a!.lastPrice, a!.changePct?.toNumber(), a!.marketValue?.toNumber(), a!.dailyPl?.toNumber(), a!.unrealisedPl?.toNumber()]).toEqual([3, -25, -300, 100, 200]);
    expect([b!.lastPrice, b!.changePct, b!.marketValue, b!.dailyPl, b!.unrealisedPl]).toEqual([null, null, null, null, null]);
    expect([c!.lastPrice, c!.marketValue, c!.unrealisedPl]).toEqual([null, null, null]);
    const tot = optionTotals([a!, b!, c!]);
    expect([tot.marketValue?.toNumber(), tot.dailyPl?.toNumber(), tot.unrealisedPl?.toNumber()]).toEqual([-300, 100, 200]);
    expect(optionTotals([b!]).marketValue).toBeNull();
  });

  it('is zero for no rows', () => {
    expect(optionTotals([])).toMatchObject({ closedCount: 0 });
    expect(optionTotals([]).premium.toNumber()).toBe(0);
  });
});

describe('strategyRows', () => {
  it('counts and totals the options of each strategy over every account', () => {
    const other: OptionStrategy = { id: 8, name: 'Empty', notes: 'x', catalogKey: null, direction: null, summary: null, legs: [], visible: true };
    const options = [
      mkOption({ strategyId: 7, accountId: 1, quantity: 1, openPrice: 2, closePrice: 3, closeDate: '2026-11-10', closeReason: 'CLOSED' }),
      mkOption({ strategyId: 7, accountId: 2, side: 'SELL', quantity: -1, openPrice: 1 }),
      mkOption({ strategyId: null }),
    ];
    const [wheel, empty] = strategyRows([strategy, other], options, securities, today);
    expect(wheel).toMatchObject({ optionCount: 2, openCount: 1 });
    expect(wheel!.totals.realisedPl.toNumber()).toBe(100);
    expect(wheel!.totals.premium.toNumber()).toBe(100);
    expect(empty).toMatchObject({ optionCount: 0, openCount: 0 });
  });
});

describe('displayState', () => {
  it('marks an open option whose expiry has passed', () => {
    expect(displayState({ state: 'OPEN', pastExpiry: true })).toBe('OPEN_PAST_EXPIRY');
    expect(displayState({ state: 'OPEN', pastExpiry: false })).toBe('OPEN');
    expect(displayState({ state: 'EXPIRED', pastExpiry: true })).toBe('EXPIRED');
    expect(displayState({ state: 'CLOSED', pastExpiry: true })).toBe('CLOSED');
  });
});

describe('idParam', () => {
  it('accepts positive integers only', () => {
    expect(idParam('12')).toBe(12);
    expect(idParam('0')).toBeNull();
    expect(idParam('new')).toBeNull();
    expect(idParam(undefined)).toBeNull();
  });
});
