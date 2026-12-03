import { describe, expect, it } from 'vitest';
import type { Tx } from '../../../domain/types';
import { holdingKey, stopLossByHolding } from './stopLoss';

function order(id: number, p: Partial<Tx>): Tx {
  return {
    id,
    accountId: 1,
    tradeDate: '2026-11-01',
    tradeTime: null,
    type: 'STOP_LOSS',
    securityId: 10,
    quantity: 5,
    price: 100,
    currency: 'USD',
    commission: 0,
    otherFee: 0,
    amount: null,
    fxFromCurrency: null,
    fxToCurrency: null,
    fxFromAmount: null,
    fxToAmount: null,
    fxRateIlsPerUsd: null,
    orderExpiryDate: null,
    orderStatus: 'ACTIVE',
    tslRefPrice: null,
    tslStepType: null,
    tslStepValue: null,
    isOpening: false,
    orderIsManual: false,
    originOrderId: null,
    resetCashIls: null,
    resetCashUsd: null,
    ...p,
  };
}

const TODAY = '2026-12-03';

describe('stopLossByHolding', () => {
  it('picks the active order with the nearest expiry and counts them', () => {
    const map = stopLossByHolding([
      order(1, { orderExpiryDate: null }),
      order(2, { type: 'TRAILING_STOP_LOSS', orderExpiryDate: '2026-12-20' }),
      order(3, { orderExpiryDate: '2026-12-10' }),
      order(4, { orderExpiryDate: '2026-12-01', orderStatus: 'EXECUTED' }),
      order(5, { orderExpiryDate: '2026-12-05', accountId: 2 }),
      order(6, { type: 'BUY', orderStatus: null }),
    ], TODAY);
    expect(map.get(holdingKey(1, 10))).toMatchObject({ nearest: { id: 3 }, count: 3 });
    expect(map.get(holdingKey(2, 10))).toMatchObject({ nearest: { id: 5 }, count: 1 });
    expect(map.size).toBe(2);
  });

  it('puts orders without expiry last', () => {
    const map = stopLossByHolding([order(7, { orderExpiryDate: null }), order(8, { orderExpiryDate: '2027-06-30' })], TODAY);
    expect(map.get(holdingKey(1, 10))?.nearest.id).toBe(8);
  });

  it('leaves out orders past their expiry but keeps one expiring today', () => {
    const map = stopLossByHolding(
      [order(9, { orderExpiryDate: '2026-11-20' }), order(10, { orderExpiryDate: '2027-01-03' }), order(11, { orderExpiryDate: TODAY, accountId: 3 })],
      TODAY,
    );
    expect(map.get(holdingKey(1, 10))).toMatchObject({ nearest: { id: 10 }, count: 1 });
    expect(map.get(holdingKey(3, 10))?.nearest.id).toBe(11);
  });
});
