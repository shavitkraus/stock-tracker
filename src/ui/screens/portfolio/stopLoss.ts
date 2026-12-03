// Stop Loss columns of My Portfolio (spec §9.2): per account + security, the ACTIVE Stop Loss or
// Trailing Stop Loss order with the nearest expiry (orders without expiry come last) and how
// many active orders there are.
import { ORDER_TYPES, type Tx } from '../../../domain/types';

export interface HoldingStopLoss {
  nearest: Tx;
  count: number;
}

export const holdingKey = (accountId: number, securityId: number): string => `${accountId}:${securityId}`;

const ORDER_SET: ReadonlySet<string> = new Set(ORDER_TYPES);

/** Earlier expiry first; no expiry last; ties by id for a stable result. */
function before(a: Tx, b: Tx): boolean {
  const ea = a.orderExpiryDate ?? '9999-12-31';
  const eb = b.orderExpiryDate ?? '9999-12-31';
  return ea !== eb ? ea < eb : a.id < b.id;
}

/** Orders already past their expiry are left out (they stay ACTIVE in storage; see orderDisplayStatus). */
export function stopLossByHolding(transactions: readonly Tx[], today: string): Map<string, HoldingStopLoss> {
  const map = new Map<string, HoldingStopLoss>();
  for (const tx of transactions) {
    if (!ORDER_SET.has(tx.type) || tx.orderStatus !== 'ACTIVE' || tx.securityId === null) continue;
    if (tx.orderExpiryDate !== null && tx.orderExpiryDate < today) continue;
    const key = holdingKey(tx.accountId, tx.securityId);
    const cur = map.get(key);
    if (!cur) map.set(key, { nearest: tx, count: 1 });
    else map.set(key, { nearest: before(tx, cur.nearest) ? tx : cur.nearest, count: cur.count + 1 });
  }
  return map;
}
