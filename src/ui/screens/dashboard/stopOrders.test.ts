import { beforeEach, describe, expect, it } from 'vitest';
import { mkTx, resetIds } from '../../../test/helpers';
import { ordersNeedingAttention } from './stopOrders';

describe('ordersNeedingAttention', () => {
  beforeEach(() => resetIds());
  const securities = new Map([
    [1, { currentPrice: 100 }],
    [2, { currentPrice: null }],
  ]);
  const today = '2026-12-03';
  const order = (p: Parameters<typeof mkTx>[0]) =>
    mkTx({ securityId: 1, quantity: 1, price: 90, orderStatus: 'ACTIVE', orderExpiryDate: '2027-01-30', ...p });

  it('keeps active orders expiring within 5 days or triggered, in scope only', () => {
    const txs = [
      order({ type: 'STOP_LOSS' }), // far expiry, not triggered → out
      order({ type: 'STOP_LOSS', orderExpiryDate: '2026-12-08' }), // 5 days → expiring
      order({ type: 'STOP_LOSS', orderExpiryDate: '2026-12-09' }), // 6 days → out
      order({ type: 'TRAILING_STOP_LOSS', price: 100 }), // price ≤ stop → triggered
      order({ type: 'STOP_LOSS', orderExpiryDate: '2026-12-02' }), // expired → out
      order({ type: 'STOP_LOSS', orderStatus: 'EXECUTED', orderExpiryDate: '2026-12-04' }), // not active
      order({ type: 'STOP_LOSS', accountId: 2, orderExpiryDate: '2026-12-04' }), // out of scope
      order({ type: 'STOP_LOSS', securityId: 2, price: 1000, orderExpiryDate: '2027-01-30' }), // no price → out
      mkTx({ type: 'SELL', securityId: 1, quantity: 1, price: 50 }),
    ];
    const out = ordersNeedingAttention(txs, securities, new Set([1]), today);
    expect(out.map((o) => [o.order.id, o.expiring, o.triggered])).toEqual([
      [4, false, true],
      [2, true, false],
    ]);
  });
});
