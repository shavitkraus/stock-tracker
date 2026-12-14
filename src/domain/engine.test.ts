import { beforeEach, describe, expect, it } from 'vitest';
import { fx2, mkOption, mkSecurity, mkTx, resetIds, units } from '../test/helpers';
import { cashBalancesAfter, computeAccountCash, computeCash } from './cash';
import { compareChrono } from './chrono';
import { addMonths, daysBetween } from './dates';
import { isProbableDuplicate } from './duplicates';
import { evaluateExpression } from './expr';
import { fifoMatch, sumMatches } from './fifo';
import { conversionFromAmounts, conversionFromRate, effectiveRate, pairTotal } from './fx';
import { computeHoldings, findIntegrityViolations } from './holdings';
import { dec, toMoney } from './money';
import {
  optionCloseOrderTime,
  optionCostBasis,
  optionDisplayName,
  optionMarketValue,
  optionOpenCash,
  optionUnrealisedPl,
  optionRealisedPl,
  optionsToExpire,
  optionTotal,
  optionState,
} from './options';
import { adjustOrdersToHolding, defaultOrderExpiry, orderDisplayStatus, ratchetTrailing, trailingTrigger } from './orders';
import { accountsInScope, accountTotalUsd, computePortfolio, holdingsList } from './portfolio';
import { normaliseQuote } from './quotes';

beforeEach(resetIds);

const A = mkSecurity({ id: 1, ticker: 'A', exchange: 'TASE', currency: 'ILS' });
const KSM = mkSecurity({ id: 2, ticker: 'KSM', exchange: 'TASE', currency: 'ILS' });
const IBI = mkSecurity({ id: 3, ticker: 'IBI', exchange: 'TASE', currency: 'ILS' });
const AMZN = mkSecurity({ id: 4, ticker: 'AMZN', currency: 'USD', currentPrice: 224.48 });

describe('§20.1 cash walk-through', () => {
  const secs = units(A, KSM, IBI, AMZN);
  const steps = (amznCommission: number) => [
    mkTx({ type: 'DEPOSIT', tradeDate: '2026-01-01', currency: 'ILS', amount: 36645 }),
    mkTx({ type: 'BUY', tradeDate: '2026-01-02', securityId: 1, quantity: 1, price: 13476.6, currency: 'ILS' }),
    mkTx({ type: 'BUY', tradeDate: '2026-01-03', securityId: 2, quantity: 1, price: 13259.4, currency: 'ILS' }),
    mkTx({ type: 'BUY', tradeDate: '2026-01-04', securityId: 3, quantity: 1, price: 9909, currency: 'ILS' }),
    mkTx({ type: 'DEPOSIT', tradeDate: '2026-01-05', currency: 'ILS', amount: 9000 }),
    mkTx({
      type: 'FX_CONVERSION',
      tradeDate: '2026-01-06',
      fxFromCurrency: 'ILS',
      fxToCurrency: 'USD',
      fxFromAmount: 9000,
      fxToAmount: 2477,
      fxRateIlsPerUsd: conversionFromAmounts('ILS', 9000, 2477).rate.toNumber(),
    }),
    mkTx({ type: 'BUY', tradeDate: '2026-01-07', securityId: 4, quantity: 11, price: 224.48, currency: 'USD', commission: amznCommission }),
  ];

  it('walks through every balance', () => {
    const txs = steps(0);
    const expected = ['36645.00', '23168.40', '9909.00', '0.00', '9000.00'];
    expected.forEach((ils, i) => expect(fx2(computeAccountCash(txs.slice(0, i + 1), [], secs).ILS)).toBe(ils));
    const afterFx = computeAccountCash(txs.slice(0, 6), [], secs);
    expect([fx2(afterFx.ILS), fx2(afterFx.USD)]).toEqual(['0.00', '2477.00']);
    expect(fx2(computeAccountCash(txs, [], secs).USD)).toBe('7.72');
  });

  it('recomputes the rate from the amount received', () => {
    expect(conversionFromAmounts('ILS', 9000, 2477).rate.toNumber()).toBe(3.633428);
  });

  it('commission 7.72 leaves 0.00 USD and the position costs 2,469.28', () => {
    const txs = steps(7.72);
    expect(fx2(computeAccountCash(txs, [], secs).USD)).toBe('0.00');
    const amzn = computeHoldings(txs).get('1:4')!;
    expect(amzn.quantity.toNumber()).toBe(11);
    expect(fx2(amzn.avgCost.times(amzn.quantity))).toBe('2469.28');
  });
});

describe('§20.2 conversion', () => {
  it('ILS → USD at 3.2', () => {
    const c = conversionFromRate('ILS', 1000, 3.2);
    expect([c.toCurrency, fx2(c.toAmount), c.factor.toString()]).toEqual(['USD', '312.50', '0.3125']);
  });
  it('USD → ILS at 3.2', () => {
    const c = conversionFromRate('USD', 100, 3.2);
    expect([c.toCurrency, fx2(c.toAmount), c.factor.toString()]).toEqual(['ILS', '320.00', '3.2']);
  });
  it('cash moves out of one currency and into the other', () => {
    const cash = computeAccountCash(
      [mkTx({ type: 'FX_CONVERSION', fxFromCurrency: 'ILS', fxToCurrency: 'USD', fxFromAmount: 1000, fxToAmount: 312.5, fxRateIlsPerUsd: 3.2 })],
      [],
      new Map(),
    );
    expect([fx2(cash.ILS), fx2(cash.USD)]).toEqual(['-1000.00', '312.50']);
  });
  it('converting 197 ILS does not make the portfolio value jump', () => {
    const rate = dec(3.64);
    const before = computeAccountCash([mkTx({ type: 'DEPOSIT', currency: 'ILS', amount: 197 })], [], new Map());
    const c = conversionFromRate('ILS', 197, rate);
    const after = computeAccountCash(
      [
        mkTx({ type: 'DEPOSIT', currency: 'ILS', amount: 197 }),
        mkTx({ type: 'FX_CONVERSION', fxFromCurrency: 'ILS', fxToCurrency: 'USD', fxFromAmount: 197, fxToAmount: c.toAmount.toNumber(), fxRateIlsPerUsd: 3.64 }),
      ],
      [],
      new Map(),
    );
    expect(pairTotal(after, 'USD', rate).minus(pairTotal(before, 'USD', rate)).abs().lte(0.01)).toBe(true);
    expect(pairTotal(after, 'ILS', rate).minus(pairTotal(before, 'ILS', rate)).abs().lte(0.02)).toBe(true);
  });
});

describe('§20.3 closed position disappears', () => {
  it('is absent from holdings, the portfolio and the count', () => {
    const txs = [
      mkTx({ type: 'BUY', tradeDate: '2026-06-16', securityId: 3, quantity: 6606, price: 1.5, currency: 'ILS' }),
      mkTx({ type: 'SELL', tradeDate: '2026-10-15', securityId: 3, quantity: 6606, price: 1.6, currency: 'ILS' }),
    ];
    expect(computeHoldings(txs).size).toBe(0);
    const p = computePortfolio({ holdings: holdingsList(txs), securities: units(IBI), cash: new Map(), scope: new Set([1]), rate: dec(3.6) });
    expect(p.rows).toHaveLength(0);
  });
});

describe('§20.4 partial sale', () => {
  it('keeps the average cost', () => {
    const h = computeHoldings([
      mkTx({ type: 'BUY', securityId: 1, quantity: 21, price: 2290.7 }),
      mkTx({ type: 'SELL', tradeDate: '2026-01-02', securityId: 1, quantity: 9, price: 2500 }),
    ]).get('1:1')!;
    expect([h.quantity.toNumber(), fx2(h.avgCost), fx2(h.avgCost.times(h.quantity))]).toEqual([12, '2290.70', '27488.40']);
  });
});

describe('§20.5 staged buys and §20.6 FIFO', () => {
  const S = mkSecurity({ id: 1, ticker: 'S', currentPrice: 12 });
  const buys = () => [
    mkTx({ type: 'BUY', tradeDate: '2026-01-01', securityId: 1, quantity: 10, price: 5, currency: 'USD' }),
    mkTx({ type: 'BUY', tradeDate: '2026-01-02', securityId: 1, quantity: 5, price: 6, currency: 'USD' }),
  ];

  it('averages 5.3333 and values the position at 12.00', () => {
    const txs = buys();
    const p = computePortfolio({ holdings: holdingsList(txs), securities: units(S), cash: new Map(), scope: new Set([1]), rate: dec(3.6) });
    const row = p.rows[0]!;
    expect(row.avgCost.toFixed(4)).toBe('5.3333');
    expect([fx2(row.purchaseCost), fx2(row.marketValue), fx2(row.profitLoss), fx2(row.profitLossPct)]).toEqual([
      '80.00',
      '180.00',
      '100.00',
      '125.00',
    ]);
    expect(fx2(row.pctOfPortfolio)).toBe('100.00');
  });

  it('matches lots first in, first out', () => {
    const txs = [...buys(), mkTx({ type: 'SELL', tradeDate: '2026-01-03', securityId: 1, quantity: 15, price: 7, currency: 'USD' })];
    const { matches, openLots } = fifoMatch(txs, units(S));
    expect(matches.map((m) => [m.quantity.toNumber(), fx2(m.profitLoss), fx2(m.profitLossPct)])).toEqual([
      [10, '20.00', '40.00'],
      [5, '5.00', '16.67'],
    ]);
    const pl = sumMatches(matches, 'profitLoss').USD;
    const cost = sumMatches(matches, 'cost').USD;
    expect([fx2(pl), fx2(cost), fx2(pl.div(cost).times(100)), fx2(sumMatches(matches, 'proceeds').USD)]).toEqual([
      '25.00',
      '80.00',
      '31.25',
      '105.00',
    ]);
    expect(openLots).toHaveLength(0);
  });

  it('allocates fees pro rata and leaves open lots', () => {
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 10, price: 5, commission: 2 }),
      mkTx({ type: 'SELL', tradeDate: '2026-01-02', securityId: 1, quantity: 4, price: 7, commission: 1 }),
    ];
    const { matches, openLots } = fifoMatch(txs, units(S));
    expect([fx2(matches[0]!.buyFees), fx2(matches[0]!.sellFees), fx2(matches[0]!.netProfitLoss)]).toEqual(['0.80', '1.00', '6.20']);
    expect([openLots[0]!.remaining.toNumber(), fx2(openLots[0]!.cost)]).toEqual([6, '30.00']);
  });
});

describe('holdings edge cases (review)', () => {
  it('a position closed exactly and reopened restarts its average and entry date', () => {
    const h = computeHoldings([
      mkTx({ type: 'BUY', tradeDate: '2026-01-01', securityId: 1, quantity: 10, price: 5 }),
      mkTx({ type: 'SELL', tradeDate: '2026-01-02', securityId: 1, quantity: 10, price: 6 }),
      mkTx({ type: 'BUY', tradeDate: '2026-01-03', securityId: 1, quantity: 10, price: 8 }),
    ]).get('1:1')!;
    expect([fx2(h.avgCost), h.firstEntryDate]).toEqual(['8.00', '2026-01-03']);
  });

  it('an opening position can be sold, with cash only from the sale', () => {
    const S = mkSecurity({ id: 1, ticker: 'S' });
    const txs = [
      mkTx({ type: 'BUY', tradeDate: '2026-01-01', securityId: 1, quantity: 45, price: 100, isOpening: true }),
      mkTx({ type: 'SELL', tradeDate: '2026-02-01', securityId: 1, quantity: 45, price: 110, commission: 2.5 }),
    ];
    expect(findIntegrityViolations(txs)).toHaveLength(0);
    expect(fx2(computeAccountCash(txs, [], units(S)).USD)).toBe('4947.50');
    expect(fx2(sumMatches(fifoMatch(txs, units(S)).matches, 'profitLoss').USD)).toBe('450.00');
  });

  it('on one date an untimed BUY sorts after a timed SELL, so that SELL oversells', () => {
    const v = findIntegrityViolations([
      mkTx({ type: 'SELL', tradeDate: '2026-01-01', tradeTime: '10:00', securityId: 1, quantity: 5, price: 1 }),
      mkTx({ type: 'BUY', tradeDate: '2026-01-01', tradeTime: null, securityId: 1, quantity: 5, price: 1 }),
    ]);
    expect(v).toHaveLength(1);
  });

  it('custom securities accept zero and negative prices', () => {
    const C = mkSecurity({ id: 7, ticker: 'C', exchange: 'OTHER', isCustom: true, quoteSymbol: null, currentPrice: -2 });
    const txs = [
      mkTx({ type: 'BUY', securityId: 7, quantity: 1, price: -3 }),
      mkTx({ type: 'BUY', securityId: 7, quantity: 1, price: 0 }),
    ];
    expect(fx2(computeAccountCash(txs, [], units(C)).USD)).toBe('3.00');
    const row = computePortfolio({ holdings: holdingsList(txs), securities: units(C), cash: new Map(), scope: new Set([1]), rate: dec(3.6) }).rows[0]!;
    expect([fx2(row.avgCost), fx2(row.marketValue), fx2(row.profitLoss), row.profitLossPct]).toEqual(['-1.50', '-4.00', '-1.00', null]);
  });
});

describe('§20.7 overselling', () => {
  it('flags the first point where quantity goes negative', () => {
    const v = findIntegrityViolations([
      mkTx({ type: 'BUY', tradeDate: '2026-01-02', securityId: 1, quantity: 5, price: 1 }),
      mkTx({ type: 'SELL', tradeDate: '2026-01-01', securityId: 1, quantity: 5, price: 1 }),
    ]);
    expect(v).toHaveLength(1);
    expect([v[0]!.date, v[0]!.quantityAfter.toNumber()]).toEqual(['2026-01-01', -5]);
  });
  it('accepts a sale of exactly what is held', () => {
    expect(
      findIntegrityViolations([
        mkTx({ type: 'BUY', securityId: 1, quantity: 5, price: 1 }),
        mkTx({ type: 'SELL', securityId: 1, quantity: 5, price: 1 }),
      ]),
    ).toHaveLength(0);
  });
});

describe('§20.9 ILA security', () => {
  it('converts agorot to shekels for cash and value', () => {
    const TEVA = mkSecurity({ id: 9, ticker: 'TEVA', exchange: 'TASE', currency: 'ILA', currentPrice: 6120 });
    const txs = [mkTx({ type: 'BUY', securityId: 9, quantity: 100, price: 6120, currency: 'ILS' })];
    expect(fx2(computeAccountCash(txs, [], units(TEVA)).ILS)).toBe('-6120.00');
    const row = computePortfolio({ holdings: holdingsList(txs), securities: units(TEVA), cash: new Map(), scope: new Set([1]), rate: dec(3.6) }).rows[0]!;
    expect([fx2(toMoney(TEVA.currentPrice, 'ILA')), fx2(row.marketValue), row.moneyCurrency]).toEqual(['61.20', '6120.00', 'ILS']);
  });
});

describe('§20.12 account update', () => {
  it('starts from the reset balances; earlier transactions no longer count', () => {
    const txs = [
      mkTx({ type: 'DEPOSIT', tradeDate: '2026-01-01', currency: 'ILS', amount: 150 }),
      mkTx({ type: 'DEPOSIT', tradeDate: '2026-01-01', currency: 'USD', amount: 20 }),
      mkTx({ type: 'ACCOUNT_RESET', tradeDate: '2026-02-01', tradeTime: '10:00', resetCashIls: 1000, resetCashUsd: 0 }),
      mkTx({ type: 'DEPOSIT', tradeDate: '2026-02-02', currency: 'USD', amount: 50 }),
    ];
    const cash = computeAccountCash(txs, [], new Map());
    expect([fx2(cash.ILS), fx2(cash.USD)]).toEqual(['1000.00', '50.00']);
  });
  it('a same-day transaction with an earlier time stays before the reset', () => {
    const txs = [
      mkTx({ type: 'ACCOUNT_RESET', tradeDate: '2026-02-01', tradeTime: '10:00', resetCashIls: 0, resetCashUsd: 0 }),
      mkTx({ type: 'DEPOSIT', tradeDate: '2026-02-01', tradeTime: '09:00', currency: 'USD', amount: 50 }),
      mkTx({ type: 'DEPOSIT', tradeDate: '2026-02-01', tradeTime: null, currency: 'USD', amount: 7 }),
    ];
    expect(fx2(computeAccountCash(txs, [], new Map()).USD)).toBe('7.00');
  });
});

describe('cash rules (§8.1)', () => {
  it('opening positions have no cash effect; fees reduce cash both ways', () => {
    const S = mkSecurity({ id: 1, ticker: 'S' });
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 10, price: 5, isOpening: true }),
      mkTx({ type: 'SELL', securityId: 1, quantity: 4, price: 7, commission: 2, otherFee: 0.5 }),
      mkTx({ type: 'DIVIDEND', currency: 'USD', amount: 3 }),
      mkTx({ type: 'TAX', currency: 'USD', amount: 1 }),
      mkTx({ type: 'FEE', currency: 'USD', amount: 0.5 }),
      mkTx({ type: 'WITHDRAWAL', currency: 'USD', amount: 10 }),
    ];
    expect(fx2(computeAccountCash(txs, [], units(S)).USD)).toBe('17.00');
  });
  it('orders change neither cash nor holdings (§20.10)', () => {
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 10, price: 5 }),
      mkTx({ type: 'STOP_LOSS', securityId: 1, quantity: 10, price: 4, orderStatus: 'ACTIVE', orderExpiryDate: '2026-02-01' }),
    ];
    expect(fx2(computeAccountCash(txs, [], units(mkSecurity({ id: 1, ticker: 'S' }))).USD)).toBe('-50.00');
    expect(computeHoldings(txs).get('1:1')!.quantity.toNumber()).toBe(10);
  });
  it('orders events by date, then time (missing time last), then id', () => {
    expect(compareChrono({ date: '2026-01-01', time: null, seq: 1 }, { date: '2026-01-01', time: '23:59', seq: 9 })).toBeGreaterThan(0);
    expect(compareChrono({ date: '2026-01-01', time: '10:00', seq: 2 }, { date: '2026-01-01', time: '10:00', seq: 9 })).toBeLessThan(0);
  });
});

describe('totals (§8.4)', () => {
  const S = mkSecurity({ id: 1, ticker: 'S', currentPrice: 10 });
  const T = mkSecurity({ id: 2, ticker: 'T', exchange: 'TASE', currency: 'ILS', currentPrice: 36 });

  it('converts both ways and keeps cash out of % of portfolio', () => {
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 10, price: 8 }),
      mkTx({ type: 'BUY', securityId: 2, quantity: 10, price: 30, currency: 'ILS' }),
    ];
    const p = computePortfolio({
      holdings: holdingsList(txs),
      securities: units(S, T),
      cash: new Map([[1, { ILS: dec(360), USD: dec(-50) }]]),
      scope: new Set([1]),
      rate: dec(3.6),
    });
    // Value: 100 USD + 360 ILS = 200 USD = 720 ILS. Cash: −50 USD + 360 ILS = 50 USD.
    expect([fx2(p.totals.inUsd.value), fx2(p.totals.inIls.value), fx2(p.totals.inUsd.cash), fx2(p.totals.inUsd.portfolio)]).toEqual([
      '200.00',
      '720.00',
      '50.00',
      '250.00',
    ]);
    expect(p.rows.map((r) => fx2(r.pctOfPortfolio))).toEqual(['50.00', '50.00']);
    // Cost 80 USD + 300 ILS = 163.33 USD; P/L 36.67 USD → 22.45 %.
    expect(fx2(p.totals.profitLossPct)).toBe('22.45');
  });

  it('"All" means active accounts; an explicit inactive account counts', () => {
    const accounts = [
      { id: 1, name: 'a', isActive: true },
      { id: 2, name: 'b', isActive: false },
    ];
    expect([...accountsInScope(accounts, 'ALL')]).toEqual([1]);
    expect([...accountsInScope(accounts, 2)]).toEqual([2]);
  });

  it('account total in USD = USD + ILS ÷ rate', () => {
    expect(fx2(accountTotalUsd({ ILS: dec(364), USD: dec(10) }, dec(3.64)))).toBe('110.00');
  });
});

describe('FX rate (§5.1)', () => {
  const auto = { rate: 3.64, rateDate: '2026-11-13', fetchedAt: '2026-11-15T07:00:00Z', source: 'BOI' as const };
  it('an override wins until a newer automatic rate arrives', () => {
    const o = { rate: 3.7, setAt: '2026-11-15T08:00:00Z' };
    expect(effectiveRate(auto, o)).toMatchObject({ isManual: true, overrideExpired: false });
    expect(effectiveRate({ ...auto, fetchedAt: '2026-11-15T09:00:00Z' }, o)).toMatchObject({ isManual: false, overrideExpired: true });
  });
  it("an override's date is its day in Israel", () => {
    // 23:30 UTC on Nov 15 = 01:30 on Nov 16 in Jerusalem.
    expect(effectiveRate(null, { rate: 3.7, setAt: '2026-11-15T23:30:00Z' })?.date).toBe('2026-11-16');
  });
});

describe('orders (§8.6)', () => {
  const order = { orderStatus: 'ACTIVE' as const, orderExpiryDate: '2026-11-19', price: 100 };
  it('is red within 5 days of expiry (§20.10) and EXPIRED after it', () => {
    expect(orderDisplayStatus(order, 120, '2026-11-15')).toEqual({ status: 'ACTIVE', expiring: true, triggered: false });
    expect(orderDisplayStatus(order, 120, '2026-11-13').expiring).toBe(false);
    expect(orderDisplayStatus(order, 120, '2026-11-20').status).toBe('EXPIRED');
  });
  it('is triggered at or below the stop price', () => {
    expect(orderDisplayStatus(order, 100, '2026-11-01').triggered).toBe(true);
  });
  it('defaults to one month ahead (§20.24)', () => {
    expect(defaultOrderExpiry('2026-01-31')).toBe('2026-02-28');
    expect(addMonths('2026-11-15', 1)).toBe('2026-12-15');
    expect(daysBetween('2026-11-15', '2026-11-19')).toBe(4);
  });
  it('trailing trigger 600 with 8 % is 552 and ratchets only upwards', () => {
    expect(trailingTrigger(600, 'PERCENT', 8).toNumber()).toBe(552);
    expect(trailingTrigger(600, 'AMOUNT', 25).toNumber()).toBe(575);
    const tsl = { tslRefPrice: 600, tslStepType: 'PERCENT' as const, tslStepValue: 8 };
    expect(ratchetTrailing(tsl, 590)).toBeNull();
    const up = ratchetTrailing(tsl, 650)!;
    expect([up.refPrice.toNumber(), up.trigger.toNumber()]).toEqual([650, 598]);
  });
  it('cancels all orders on a closed position, reduces those above what is left (§20.22)', () => {
    const orders = [
      { id: 1, quantity: 55 },
      { id: 2, quantity: 10 },
    ];
    expect(adjustOrdersToHolding(orders, dec(35))).toEqual([{ orderId: 1, action: 'REDUCE', fromQuantity: 55, toQuantity: dec(35) }]);
    expect(adjustOrdersToHolding(orders, dec(0)).map((a) => a.action)).toEqual(['CANCEL', 'CANCEL']);
  });
});

describe('§20.20 amount expressions', () => {
  it.each([
    ['18+100', '118'],
    ['(10 + 5) * 2', '30'],
    ['100/8', '12.5'],
    ['-5 + 10', '5'],
    ['1,000 + 0.5', '1000.5'],
    ['2 × 3 − 1', '5'],
  ])('%s = %s', (input, expected) => {
    const r = evaluateExpression(input);
    expect(r.ok && r.value.toString()).toBe(expected);
  });
  it.each(['', '1+', '(2', '1/0', 'abc', '2 3'])('rejects %j', (input) => {
    expect(evaluateExpression(input).ok).toBe(false);
  });
});

describe('duplicates (§8.8)', () => {
  const base = { accountId: 1, tradeDate: '2026-01-01', tradeTime: null, type: 'BUY' as const, securityId: 1, quantity: 5, currency: 'USD' as const, amount: 50 };
  it('compares security trades by security and quantity, cash by currency and amount', () => {
    expect(isProbableDuplicate(base, { ...base, amount: 99 })).toBe(true);
    expect(isProbableDuplicate(base, { ...base, quantity: 6 })).toBe(false);
    const dep = { ...base, type: 'DEPOSIT' as const, securityId: null, quantity: null };
    expect(isProbableDuplicate(dep, { ...dep, amount: 51 })).toBe(false);
  });
  it('compares conversions by from-currency and amount, resets by balances', () => {
    const fx = { ...base, type: 'FX_CONVERSION' as const, securityId: null, quantity: null, fxFromCurrency: 'ILS' as const, fxFromAmount: 1000 };
    expect(isProbableDuplicate(fx, { ...fx, fxFromCurrency: 'USD', fxFromAmount: 500 })).toBe(false);
    expect(isProbableDuplicate(fx, { ...fx })).toBe(true);
    const reset = { ...base, type: 'ACCOUNT_RESET' as const, securityId: null, quantity: null, resetCashIls: 1, resetCashUsd: 2 };
    expect(isProbableDuplicate(reset, { ...reset, resetCashUsd: 3 })).toBe(false);
  });
  it('different times are not duplicates; a missing time matches any time', () => {
    expect(isProbableDuplicate({ ...base, tradeTime: '10:00' }, { ...base, tradeTime: '11:00' })).toBe(false);
    expect(isProbableDuplicate({ ...base, tradeTime: '10:00' }, base)).toBe(true);
  });
});

describe('quotes (§6.4)', () => {
  it('normalises agorot and shekels and rejects other mismatches', () => {
    expect(normaliseQuote('ILS', 14030, 'ILA')).toEqual({ ok: true, price: 140.3 });
    expect(normaliseQuote('ILA', 140.3, 'ILS')).toEqual({ ok: true, price: 14030 });
    expect(normaliseQuote('USD', 162.85, 'USD')).toEqual({ ok: true, price: 162.85 });
    expect(normaliseQuote('USD', 10, 'GBp').ok).toBe(false);
    expect(normaliseQuote('USD', 0, 'USD').ok).toBe(false);
  });
});

describe('options (SPEC_ADDENDUM §D)', () => {
  it('names HPE Nov06\'26 76 C', () => {
    expect(optionDisplayName('HPE', '2026-11-06', 76, 'CALL')).toBe("HPE Nov06'26 76 C");
    expect(optionDisplayName('SPY', '2027-01-15', 512.5, 'PUT')).toBe("SPY Jan15'27 512.5 P");
  });
  it('total = quantity × price × 100, negative for a sale', () => {
    expect(fx2(optionTotal(-1, 2.5))).toBe('-250.00');
    expect(fx2(optionTotal(2, 1.1))).toBe('220.00');
  });
  it.each([
    ['bought 1.00, closed 1.20', 1, 1, 1.2, '20.00'],
    ['sold 1.00, closed 0.90', -1, 1, 0.9, '10.00'],
    ['sold 1.00, closed 1.20', -1, 1, 1.2, '-20.00'],
    ['bought 1.00, expired', 1, 1, 0, '-100.00'],
    ['sold 1.00, expired', -1, 1, 0, '100.00'],
  ])('%s → %s', (_label, quantity, openPrice, closePrice, pl) => {
    const o = mkOption({ quantity, side: quantity > 0 ? 'BUY' : 'SELL', openPrice, closePrice, closeDate: '2026-12-01', closeReason: 'CLOSED' });
    expect(fx2(optionRealisedPl(o))).toBe(pl);
  });
  it('premiums and closes move USD cash', () => {
    const sold = mkOption({ quantity: -2, side: 'SELL', openPrice: 1.5, openCommission: 1 });
    expect(fx2(computeAccountCash([], [sold], new Map()).USD)).toBe('299.00');
    const closed = { ...sold, closePrice: 0.5, closeDate: '2026-11-20', closeReason: 'CLOSED' as const, closeCommission: 1 };
    expect(fx2(computeAccountCash([], [closed], new Map()).USD)).toBe('198.00');
    expect(fx2(optionRealisedPl(closed))).toBe('198.00');
  });
  it('expires open options after their expiry date', () => {
    const open = mkOption({ expiryDate: '2026-11-20' });
    expect(optionsToExpire([open], '2026-11-20')).toHaveLength(0);
    expect(optionsToExpire([open], '2026-11-21')).toHaveLength(1);
    expect(optionState({ closePrice: 0, closeReason: 'EXPIRED' })).toBe('EXPIRED');
  });
});

describe('cashBalancesAfter — the balance columns of the log', () => {
  const secs = new Map([
    [1, { currency: 'USD' as const }],
    [2, { currency: 'ILS' as const }],
  ]);
  const show = (m: ReturnType<typeof cashBalancesAfter>, txs: readonly { id: number }[]) => txs.map((x) => [m.get(`tx:${x.id}`)!.ILS.toNumber(), m.get(`tx:${x.id}`)!.USD.toNumber()]);

  it("the owner's example: $100 bought, then 2 shares at 250 ₪", () => {
    const txs = [
      mkTx({ type: 'ACCOUNT_RESET', tradeDate: '2026-11-01', resetCashIls: 1000, resetCashUsd: 1000 }),
      mkTx({ type: 'BUY', tradeDate: '2026-11-02', securityId: 1, quantity: 1, price: 100 }),
      mkTx({ type: 'BUY', tradeDate: '2026-11-03', securityId: 2, quantity: 2, price: 250 }),
    ];
    expect(show(cashBalancesAfter(txs, [], secs), txs)).toEqual([
      [1000, 1000],
      [1000, 900],
      [500, 900],
    ]);
  });

  it('by date whatever the entry order, per account, with option premiums, ending at the cash of the account', () => {
    const late = mkTx({ type: 'WITHDRAWAL', tradeDate: '2026-11-10', amount: 30, currency: 'USD' });
    const first = mkTx({ type: 'DEPOSIT', tradeDate: '2026-11-01', amount: 100, currency: 'USD' });
    const other = mkTx({ type: 'DEPOSIT', tradeDate: '2026-11-05', amount: 7, currency: 'ILS', accountId: 2 });
    const order = mkTx({ type: 'STOP_LOSS', tradeDate: '2026-11-12', securityId: 1, quantity: 1, price: 1 });
    // Sold at 2 on 05/11: +200 between the two actions.
    const option = mkOption({ side: 'SELL', quantity: -1, openPrice: 2, openDate: '2026-11-05' });
    const txs = [late, first, other, order];
    const after = cashBalancesAfter(txs, [option], secs);
    expect(show(after, txs)).toEqual([
      [0, 270],
      [0, 100],
      [7, 0],
      [0, 270],
    ]);
    expect(after.get(`open:${option.id}`)!.USD.toNumber()).toBe(300);
    expect(after.get(`tx:${order.id}`)!.USD.toNumber()).toBe(computeCash(txs, [option], secs).get(1)!.USD.toNumber());
  });
});
describe("option figures against the owner's broker screen (2026-12-14)", () => {
  // position, average price, market price → cash at the opening, cost basis, market value, unrealised P/L
  it.each([
    ['QQQ', -2, 5.29, 9.1824, 1058, -1058, -1836.48, -778.48],
    ['PLTR', -1, 6.18, 4.6605, 618, -618, -466.05, 151.95],
    ['SPY', -1, 4.18, 8.9064, 418, -418, -890.64, -472.64],
    ['XLF', 1, 10.84, 8.0962, -1084, 1084, 809.62, -274.38],
  ])('%s', (_name, quantity, openPrice, lastPrice, cash, cost, value, pl) => {
    const o = mkOption({ side: quantity < 0 ? 'SELL' : 'BUY', quantity, openPrice, lastPrice, openCommission: 0 });
    expect([optionOpenCash(o), optionCostBasis(o), optionMarketValue(o)!, optionUnrealisedPl(o)!].map((d) => d.toNumber())).toEqual([cash, cost, value, pl]);
  });

  it('a close on the opening day is placed after the opening', () => {
    const day = { openDate: '2026-12-14', closeDate: '2026-12-14' };
    expect(optionCloseOrderTime({ ...day, openTime: null, closeTime: '10:00' })).toBeNull();
    expect(optionCloseOrderTime({ ...day, openTime: '12:00', closeTime: '10:00' })).toBe('12:00');
    expect(optionCloseOrderTime({ ...day, openTime: '09:00', closeTime: '10:00' })).toBe('10:00');
    expect(optionCloseOrderTime({ ...day, closeDate: '2026-12-15', openTime: null, closeTime: '10:00' })).toBe('10:00');
  });
});
