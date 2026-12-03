import { beforeEach, describe, expect, it } from 'vitest';
import { mkTx, resetIds } from '../../../test/helpers';
import { dec } from '../../../domain/money';
import type { Holding } from '../../../domain/holdings';
import type { Security } from '../../../domain/types';
import { addOrderPath, defaultStopLossFilters, matchesSearch, pctChange, stopLossRows } from './stopLossRows';

const sec = (p: Partial<Security> & Pick<Security, 'id'>): Security => ({
  name: `Name ${p.id}`,
  ticker: `T${p.id}`,
  exchange: 'NYSE',
  isCustom: false,
  quoteSymbol: null,
  currency: 'USD',
  currentPrice: 100,
  ...p,
});

const holding = (accountId: number, securityId: number, avgCost: number, quantity = 10): Holding => ({
  accountId,
  securityId,
  quantity: dec(quantity),
  avgCost: dec(avgCost),
  firstEntryDate: '2026-01-01',
});

describe('pctChange', () => {
  it('computes (b − a) / a × 100 with decimals', () => {
    expect(pctChange(80, 100)!.toNumber()).toBe(25);
    expect(pctChange(100, 90)!.toNumber()).toBe(-10);
    expect(pctChange(0.1, 0.3)!.toString()).toBe('200');
  });
  it('is null when an input is missing or the base is zero', () => {
    expect(pctChange(null, 1)).toBeNull();
    expect(pctChange(1, undefined)).toBeNull();
    expect(pctChange(0, 5)).toBeNull();
  });
});

describe('matchesSearch', () => {
  it('matches name or ticker, case-insensitive; empty matches all', () => {
    const s = { name: 'Apple Inc', ticker: 'AAPL' };
    expect(matchesSearch(s, 'aap')).toBe(true);
    expect(matchesSearch(s, 'apple')).toBe(true);
    expect(matchesSearch(s, ' ')).toBe(true);
    expect(matchesSearch(s, 'msft')).toBe(false);
  });
});

describe('stopLossRows', () => {
  beforeEach(() => resetIds());
  const today = '2026-12-03';
  const securities = new Map([
    [1, sec({ id: 1, name: 'Apple', ticker: 'AAPL', currentPrice: 100 })],
    [2, sec({ id: 2, name: 'Teva', ticker: 'TEVA', currency: 'ILA', currentPrice: null })],
  ]);
  const holdings = [holding(1, 1, 80), holding(2, 1, 50)];
  const order = (p: Parameters<typeof mkTx>[0]) =>
    mkTx({ securityId: 1, quantity: 5, price: 90, orderStatus: 'ACTIVE', orderExpiryDate: '2027-01-30', ...p });

  const txs = [
    order({ type: 'STOP_LOSS' }), // 1: active, far expiry
    order({ type: 'TRAILING_STOP_LOSS', price: 100, tslRefPrice: 110, tslStepType: 'PERCENT', tslStepValue: 9.0909 }), // 2: triggered
    order({ type: 'STOP_LOSS', orderExpiryDate: '2026-12-08' }), // 3: expiring (5 days)
    order({ type: 'STOP_LOSS', orderExpiryDate: '2026-12-02', price: 200 }), // 4: expired (derived)
    order({ type: 'STOP_LOSS', orderStatus: 'EXECUTED' }), // 5
    order({ type: 'STOP_LOSS', orderStatus: 'CANCELLED' }), // 6
    order({ type: 'STOP_LOSS', accountId: 2 }), // 7: other account
    order({ type: 'STOP_LOSS', securityId: 2, price: 1000, orderExpiryDate: null }), // 8: no price, no holding
    mkTx({ type: 'SELL', securityId: 1, quantity: 1, price: 50 }), // 9: not an order
    mkTx({ type: 'BUY', securityId: 1, quantity: 1, price: 50 }), // 10: not an order
  ];
  const run = (p: { scope?: number[]; search?: string; includeInactive?: boolean } = {}) =>
    stopLossRows({
      transactions: txs,
      holdings,
      securities,
      scope: new Set(p.scope ?? [1]),
      filters: { search: p.search ?? '', includeInactive: p.includeInactive ?? false },
      today,
    });

  it('lists live orders of the accounts in scope only', () => {
    expect(run().map((r) => r.order.id)).toEqual([1, 2, 3, 8]);
    expect(run({ scope: [1, 2] }).map((r) => r.order.id)).toEqual([1, 2, 3, 7, 8]);
  });

  it('the toggle adds executed, cancelled and expired orders', () => {
    const rows = run({ includeInactive: true });
    expect(rows.map((r) => [r.order.id, r.status])).toEqual([
      [1, 'ACTIVE'],
      [2, 'ACTIVE'],
      [3, 'ACTIVE'],
      [4, 'EXPIRED'],
      [5, 'EXECUTED'],
      [6, 'CANCELLED'],
      [8, 'ACTIVE'],
    ]);
  });

  it('flags expiring/expired rows, triggered live rows and what can be executed', () => {
    const byId = new Map(run({ includeInactive: true }).map((r) => [r.order.id, r]));
    expect(byId.get(1)).toMatchObject({ expiring: false, triggered: false, executable: true });
    expect(byId.get(2)).toMatchObject({ expiring: false, triggered: true, executable: true });
    expect(byId.get(3)).toMatchObject({ expiring: true, triggered: false, executable: true });
    // Expired: red, not executable, and not "triggered" even though 100 ≤ 200.
    expect(byId.get(4)).toMatchObject({ expiring: true, triggered: false, executable: false });
    expect(byId.get(5)).toMatchObject({ expiring: false, triggered: false, executable: false });
  });

  it('takes the buy price from the holding of the same account and computes the percentages', () => {
    const [r1] = run();
    expect(r1!.buyPrice!.toNumber()).toBe(80);
    expect(r1!.pctBuyToCurrent!.toNumber()).toBe(25); // 80 → 100
    expect(r1!.pctBuyToStop!.toNumber()).toBe(12.5); // 80 → 90
    expect(r1!.pctCurrentToStop!.toNumber()).toBe(-10); // 100 → 90
    const r7 = run({ scope: [2] })[0]!;
    expect(r7.buyPrice!.toNumber()).toBe(50);
  });

  it('leaves percentages empty when the price or the holding is missing', () => {
    const r8 = run().find((r) => r.order.id === 8)!;
    expect(r8.buyPrice).toBeNull();
    expect(r8.pctBuyToCurrent).toBeNull();
    expect(r8.pctBuyToStop).toBeNull();
    expect(r8.pctCurrentToStop).toBeNull();
  });

  it('filters by security name or ticker', () => {
    expect(run({ search: 'teva' }).map((r) => r.order.id)).toEqual([8]);
    expect(run({ search: 'AAP' }).map((r) => r.order.id)).toEqual([1, 2, 3]);
  });
});

describe('screen helpers', () => {
  it('defaults the account to the global filter', () => {
    expect(defaultStopLossFilters(3)).toEqual({ account: 3, search: '', includeInactive: false });
  });
  it('builds the Add path with the account when one is selected', () => {
    expect(addOrderPath('ALL')).toBe('/transactions/new?type=STOP_LOSS');
    expect(addOrderPath(4)).toBe('/transactions/new?type=STOP_LOSS&account=4');
  });
});
