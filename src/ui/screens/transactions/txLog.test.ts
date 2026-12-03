import { beforeEach, describe, expect, it } from 'vitest';
import { mkTx, resetIds } from '../../../test/helpers';
import { cashEffectLegs, chronoSortValue, defaultLogFilters, matchesLogFilters } from './txLog';

const securities = new Map([
  [1, { currency: 'USD' as const, ticker: 'NVDA', name: 'Nvidia' }],
  [2, { currency: 'ILA' as const, ticker: 'TEVA', name: 'טבע' }],
]);

beforeEach(() => resetIds());

describe('matchesLogFilters', () => {
  const f = { ...defaultLogFilters('2026-12-03', 'ALL' as const), range: { from: null, to: null } };

  it('default range is one month back until today', () => {
    expect(defaultLogFilters('2026-12-03', 4).range).toEqual({ from: '2026-11-03', to: '2026-12-03' });
    expect(defaultLogFilters('2026-12-03', 4).account).toBe(4);
  });

  it('date, account, type, ticker, name', () => {
    const tx = mkTx({ type: 'BUY', accountId: 2, securityId: 1, quantity: 5, price: 100, tradeDate: '2026-11-20' });
    expect(matchesLogFilters(tx, f, securities)).toBe(true);
    expect(matchesLogFilters(tx, { ...f, range: { from: '2026-11-21', to: null } }, securities)).toBe(false);
    expect(matchesLogFilters(tx, { ...f, range: { from: null, to: '2026-11-19' } }, securities)).toBe(false);
    expect(matchesLogFilters(tx, { ...f, account: 3 }, securities)).toBe(false);
    expect(matchesLogFilters(tx, { ...f, account: 2 }, securities)).toBe(true);
    expect(matchesLogFilters(tx, { ...f, type: 'SELL' }, securities)).toBe(false);
    expect(matchesLogFilters(tx, { ...f, ticker: 'nv' }, securities)).toBe(true);
    expect(matchesLogFilters(tx, { ...f, ticker: 'TEV' }, securities)).toBe(false);
    expect(matchesLogFilters(tx, { ...f, name: 'vid' }, securities)).toBe(true);
    // a cash row has no security: a ticker filter excludes it
    expect(matchesLogFilters(mkTx({ type: 'DEPOSIT', amount: 5, currency: 'USD', tradeDate: '2026-11-20' }), { ...f, ticker: 'n' }, securities)).toBe(false);
  });

  it('quantity and price ranges; price compares in money (agorot → shekels)', () => {
    const teva = mkTx({ type: 'BUY', securityId: 2, quantity: 10, price: 4500 });
    expect(matchesLogFilters(teva, { ...f, price: { min: 40, max: 50 } }, securities)).toBe(true);
    expect(matchesLogFilters(teva, { ...f, price: { min: 100, max: null } }, securities)).toBe(false);
    expect(matchesLogFilters(teva, { ...f, quantity: { min: 10, max: 10 } }, securities)).toBe(true);
    expect(matchesLogFilters(teva, { ...f, quantity: { min: null, max: 9 } }, securities)).toBe(false);
    expect(matchesLogFilters(mkTx({ type: 'DEPOSIT', amount: 5 }), { ...f, quantity: { min: 1, max: null } }, securities)).toBe(false);
  });
});

describe('chronoSortValue', () => {
  it('date, then time (missing last), then id', () => {
    const a = chronoSortValue({ tradeDate: '2026-11-01', tradeTime: '10:00', id: 9 });
    const b = chronoSortValue({ tradeDate: '2026-11-01', tradeTime: null, id: 2 });
    const c = chronoSortValue({ tradeDate: '2026-11-01', tradeTime: null, id: 10 });
    const d = chronoSortValue({ tradeDate: '2026-11-02', tradeTime: '00:00', id: 1 });
    expect([d, c, b, a].sort()).toEqual([a, b, c, d]);
  });
});

describe('cashEffectLegs', () => {
  it('signed, including fees; opening buy and orders have none', () => {
    const buy = mkTx({ type: 'BUY', securityId: 2, quantity: 10, price: 4500, commission: 5, otherFee: 1 });
    expect(cashEffectLegs(buy, securities).legs.map((l) => [l.currency, l.amount.toString()])).toEqual([['ILS', '-456']]);
    const sell = mkTx({ type: 'SELL', securityId: 1, quantity: 2, price: 10.1, commission: 1 });
    expect(cashEffectLegs(sell, securities).legs[0]!.amount.toString()).toBe('19.2');
    expect(cashEffectLegs(mkTx({ type: 'BUY', securityId: 1, quantity: 1, price: 1, isOpening: true }), securities).legs).toEqual([]);
    expect(cashEffectLegs(mkTx({ type: 'STOP_LOSS', securityId: 1, quantity: 1, price: 1 }), securities).legs).toEqual([]);
  });

  it('FX shows both legs, outgoing first', () => {
    const fx = mkTx({ type: 'FX_CONVERSION', fxFromCurrency: 'USD', fxToCurrency: 'ILS', fxFromAmount: 100, fxToAmount: 320 });
    expect(cashEffectLegs(fx, securities).legs.map((l) => [l.currency, l.amount.toString()])).toEqual([
      ['USD', '-100'],
      ['ILS', '320'],
    ]);
  });

  it('Account Update shows the reset balances', () => {
    const r = cashEffectLegs(mkTx({ type: 'ACCOUNT_RESET', resetCashIls: 100, resetCashUsd: 0 }), securities);
    expect(r.reset).toBe(true);
    expect(r.legs.map((l) => [l.currency, l.amount.toString()])).toEqual([
      ['ILS', '100'],
      ['USD', '0'],
    ]);
  });
});
