// Stop Loss and Trailing Stop Loss rules (spec §8.6).
import { addMonths, daysBetween } from './dates';
import { dec, round6, type Decimal } from './money';
import type { Tx } from './types';

export const EXPIRING_WITHIN_DAYS = 5;

export const defaultOrderExpiry = (today: string): string => addMonths(today, 1);

export interface OrderDisplayStatus {
  status: 'ACTIVE' | 'EXECUTED' | 'CANCELLED' | 'EXPIRED';
  /** Active and expiring within 5 days (or today): the row is painted red. */
  expiring: boolean;
  /** Active and the current price is at or below the stop price: the row is highlighted. */
  triggered: boolean;
}

/** Derived status for display. Prices are compared in the security's quote unit. */
export function orderDisplayStatus(
  order: Pick<Tx, 'orderStatus' | 'orderExpiryDate' | 'price'>,
  currentPrice: number | null,
  today: string,
): OrderDisplayStatus {
  if (order.orderStatus !== 'ACTIVE') {
    return { status: order.orderStatus ?? 'CANCELLED', expiring: false, triggered: false };
  }
  const days = order.orderExpiryDate ? daysBetween(today, order.orderExpiryDate) : Infinity;
  const triggered = currentPrice !== null && order.price !== null && currentPrice <= order.price;
  if (days < 0) return { status: 'EXPIRED', expiring: true, triggered };
  return { status: 'ACTIVE', expiring: days <= EXPIRING_WITHIN_DAYS, triggered };
}

/** Trailing stop trigger: ref × (1 − pct/100) or ref − amount (600 with 8 % → 552). */
export function trailingTrigger(ref: number | Decimal, stepType: 'PERCENT' | 'AMOUNT', stepValue: number | Decimal): Decimal {
  const r = dec(ref);
  const step = dec(stepValue);
  return round6(stepType === 'PERCENT' ? r.times(dec(1).minus(step.div(100))) : r.minus(step));
}

/**
 * After a price update: if the price rose above the reference, the reference and trigger move up.
 * They never move down. Returns null when nothing changes.
 */
export function ratchetTrailing(
  order: Pick<Tx, 'tslRefPrice' | 'tslStepType' | 'tslStepValue'>,
  currentPrice: number,
): { refPrice: Decimal; trigger: Decimal } | null {
  if (order.tslRefPrice === null || order.tslStepType === null || order.tslStepValue === null) return null;
  if (!(currentPrice > order.tslRefPrice)) return null;
  const refPrice = round6(dec(currentPrice));
  return { refPrice, trigger: trailingTrigger(refPrice, order.tslStepType, order.tslStepValue) };
}

export type OrderAdjustment =
  | { orderId: number; action: 'CANCEL' }
  | { orderId: number; action: 'REDUCE'; fromQuantity: number; toQuantity: Decimal };

/**
 * "No orphan orders" (spec §8.6): given the active orders of one account+security and the
 * quantity still held, cancel them all when the position is closed, otherwise reduce any
 * order that exceeds the remaining quantity.
 */
export function adjustOrdersToHolding(
  activeOrders: readonly Pick<Tx, 'id' | 'quantity'>[],
  remaining: Decimal,
): OrderAdjustment[] {
  const out: OrderAdjustment[] = [];
  for (const o of activeOrders) {
    if (remaining.lte(0)) out.push({ orderId: o.id, action: 'CANCEL' });
    else if (dec(o.quantity).gt(remaining)) {
      out.push({ orderId: o.id, action: 'REDUCE', fromQuantity: o.quantity ?? 0, toQuantity: remaining });
    }
  }
  return out;
}

type LinkCandidate = Pick<Tx, 'id' | 'type' | 'accountId' | 'securityId' | 'orderStatus'> & { sourceBuyId: number | null };

/**
 * The Stop Loss order that belongs to a BUY ("Buy with Stop Loss"), for editing the BUY:
 * - the ACTIVE STOP_LOSS linked to it by source_buy_id;
 * - none when its linked order(s) are all executed or cancelled (those are never touched);
 * - data from before the link existed: the single ACTIVE, unlinked STOP_LOSS on the BUY's account
 *   and security, when there is exactly one; otherwise none (a new order is created instead).
 */
export function linkedStopLoss<T extends LinkCandidate>(
  txs: readonly T[],
  buy: Pick<Tx, 'id' | 'accountId' | 'securityId'>,
): T | null {
  const linked = txs.filter((t) => t.type === 'STOP_LOSS' && t.sourceBuyId === buy.id);
  if (linked.length) return linked.find((t) => t.orderStatus === 'ACTIVE') ?? null;
  if (buy.securityId === null) return null;
  const legacy = txs.filter(
    (t) =>
      t.type === 'STOP_LOSS' &&
      t.orderStatus === 'ACTIVE' &&
      t.sourceBuyId === null &&
      t.accountId === buy.accountId &&
      t.securityId === buy.securityId,
  );
  return legacy.length === 1 ? legacy[0]! : null;
}
