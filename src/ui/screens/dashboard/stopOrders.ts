// Dashboard short list of Stop Loss orders that need attention (spec §9.1, §8.6): active orders of
// the accounts in scope that expire within 5 days or are triggered. Expired orders are left out
// (they are no longer live; the Stop Loss screen shows them).
import { orderDisplayStatus } from '../../../domain/orders';
import { ORDER_TYPES, type Security, type Tx } from '../../../domain/types';

export interface AttentionOrder<S extends Pick<Security, 'currentPrice'>> {
  order: Tx;
  security: S;
  expiring: boolean;
  triggered: boolean;
}

export function ordersNeedingAttention<S extends Pick<Security, 'currentPrice'>>(
  transactions: readonly Tx[],
  securities: ReadonlyMap<number, S>,
  scope: ReadonlySet<number>,
  today: string,
): AttentionOrder<S>[] {
  const out: AttentionOrder<S>[] = [];
  for (const order of transactions) {
    if (!(ORDER_TYPES as readonly string[]).includes(order.type)) continue;
    if (order.orderStatus !== 'ACTIVE' || !scope.has(order.accountId) || order.securityId === null) continue;
    const security = securities.get(order.securityId);
    if (!security) continue;
    const s = orderDisplayStatus(order, security.currentPrice, today);
    if (s.status !== 'ACTIVE' || !(s.expiring || s.triggered)) continue;
    out.push({ order, security, expiring: s.expiring, triggered: s.triggered });
  }
  // Triggered first, then the soonest expiry; orders without expiry last.
  return out.sort(
    (a, b) =>
      Number(b.triggered) - Number(a.triggered) ||
      (a.order.orderExpiryDate ?? '9999-12-31').localeCompare(b.order.orderExpiryDate ?? '9999-12-31') ||
      a.order.id - b.order.id,
  );
}
