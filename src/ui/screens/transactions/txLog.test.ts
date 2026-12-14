import { beforeEach, describe, expect, it } from 'vitest';
import { mkOption, mkTx, resetIds } from '../../../test/helpers';
import { cashEffectLegs, chronoSortValue, defaultLogFilters, logQuantity, matchesLogFilters, matchesOptionEvent, moneyPrice, optionEvents, optionSortValue, savedTypes } from './txLog';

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
    expect(matchesLogFilters(tx, { ...f, types: ['SELL'] }, securities)).toBe(false);
    expect(matchesLogFilters(tx, { ...f, types: ['SELL', 'BUY'] }, securities)).toBe(true);
    expect(matchesLogFilters(tx, { ...f, ticker: 'nv' }, securities)).toBe(true);
    expect(matchesLogFilters(tx, { ...f, ticker: 'TEV' }, securities)).toBe(false);
    expect(matchesLogFilters(tx, { ...f, name: 'vid' }, securities)).toBe(true);
    // a cash row has no security: a ticker filter excludes it
    expect(matchesLogFilters(mkTx({ type: 'DEPOSIT', amount: 5, currency: 'USD', tradeDate: '2026-11-20' }), { ...f, ticker: 'n' }, securities)).toBe(false);
  });

  it('remembered types: a list, a single type of an older version, or nothing', () => {
    expect(savedTypes({ types: ['SELL', 'BUY', 'bogus'] })).toEqual(['BUY', 'SELL']);
    expect(savedTypes({ type: 'TAX' })).toEqual(['TAX']);
    expect(savedTypes({ type: 'ALL' })).toEqual([]);
    expect(savedTypes({ types: [], type: 'TAX' })).toEqual([]);
  });

  it('a conversion: quantity is the dollars, price the rate, in both directions', () => {
    const buy = mkTx({ type: 'FX_CONVERSION', fxFromCurrency: 'ILS', fxToCurrency: 'USD', fxFromAmount: 365, fxToAmount: 100, fxRateIlsPerUsd: 3.65 });
    const sell = mkTx({ type: 'FX_CONVERSION', fxFromCurrency: 'USD', fxToCurrency: 'ILS', fxFromAmount: 50, fxToAmount: 160 }); // no stored rate
    expect([buy, sell].map((x) => [logQuantity(x)!.toNumber(), moneyPrice(x, securities)!.toNumber()])).toEqual([
      [100, 3.65],
      [50, 3.2],
    ]);
    expect(matchesLogFilters(buy, { ...f, quantity: { min: 100, max: 100 }, price: { min: 3.6, max: 3.7 } }, securities)).toBe(true);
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

describe('option lines', () => {
  const f = { ...defaultLogFilters('2026-12-03', 'ALL' as const), range: { from: null, to: null } };
  const sold = { side: 'SELL' as const, quantity: -2, openPrice: 5.29, openCommission: 1.5, openDate: '2026-11-01', openTime: '10:00' };

  it('opening and closing of a sold option: received, then paid', () => {
    const o = mkOption({ ...sold, closeDate: '2026-11-20', closeTime: '11:00', closePrice: 9, closeCommission: 1.5, closeReason: 'CLOSED' });
    expect(optionEvents([o]).map((e) => [e.ref, e.type, e.side, e.quantity.toNumber(), e.price, e.cash.toNumber()])).toEqual([
      [`open:${o.id}`, 'OPTION_OPEN', 'SELL', -2, 5.29, 1056.5],
      [`close:${o.id}`, 'OPTION_CLOSE', 'BUY', 2, 9, -1801.5],
    ]);
  });

  it('an open option has one line; an expired one ends without money', () => {
    expect(optionEvents([mkOption(sold)])).toHaveLength(1);
    const expired = optionEvents([mkOption({ ...sold, closeDate: '2026-12-18', closePrice: 0, closeCommission: 0, closeReason: 'EXPIRED' })])[1]!;
    expect([expired.type, expired.side, expired.cash.isZero()]).toEqual(['OPTION_EXPIRE', null, true]);
  });

  it('filters and order', () => {
    const [e] = optionEvents([mkOption(sold)]);
    expect(matchesOptionEvent(e!, f, securities)).toBe(true);
    expect(matchesOptionEvent(e!, { ...f, types: ['BUY', 'OPTION_OPEN'] }, securities)).toBe(true);
    expect(matchesOptionEvent(e!, { ...f, types: ['SELL'] }, securities)).toBe(false);
    expect(matchesOptionEvent(e!, { ...f, ticker: 'nv' }, securities)).toBe(true);
    expect(matchesOptionEvent(e!, { ...f, account: 2 }, securities)).toBe(false);
    const tx = chronoSortValue({ tradeDate: '2026-11-01', tradeTime: '10:00', id: 99 });
    const later = chronoSortValue({ tradeDate: '2026-11-01', tradeTime: '10:01', id: 1 });
    expect([later, optionSortValue(e!), tx].sort()).toEqual([tx, optionSortValue(e!), later]);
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
