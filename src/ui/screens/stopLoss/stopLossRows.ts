// Stop Loss screen rows (spec §9.5, §8.6): every Stop Loss / Trailing Stop Loss order with its
// derived status, the holding's average cost and the three percentages, filtered by the screen's
// status toggle, account and security search. Pure, so it is tested without the UI.
import { holdingKey, type Holding } from '../../../domain/holdings';
import { dec, type Decimal } from '../../../domain/money';
import { orderDisplayStatus, type OrderDisplayStatus } from '../../../domain/orders';
import { ORDER_TYPES, type AccountFilter, type Security, type Tx } from '../../../domain/types';

export interface StopLossFilters {
  /** The per-screen account filter; its initial value is the global account filter. */
  account: AccountFilter;
  /** Matched against the security's name or ticker. */
  search: string;
  /** Also list executed, cancelled and expired orders. */
  includeInactive: boolean;
}

export const defaultStopLossFilters = (globalAccount: AccountFilter): StopLossFilters => ({
  account: globalAccount,
  search: '',
  includeInactive: false,
});

type SecurityLike = Pick<Security, 'id' | 'name' | 'ticker' | 'currency' | 'currentPrice'>;

export interface StopLossRow<T extends Tx, S extends SecurityLike> {
  order: T;
  security: S;
  status: OrderDisplayStatus['status'];
  /** Active and expiring within 5 days, or expired: the row is painted red. */
  expiring: boolean;
  /** Active and the current price is at or below the stop price: the row is highlighted. */
  triggered: boolean;
  /** Execute is offered only for orders that are still live. */
  executable: boolean;
  /** Average cost of the account's holding, in the quote unit; null when nothing is held. */
  buyPrice: Decimal | null;
  /** (b − a) / a × 100; null when an input is missing or a is zero. */
  pctBuyToCurrent: Decimal | null;
  pctBuyToStop: Decimal | null;
  pctCurrentToStop: Decimal | null;
}

const ORDER_SET: ReadonlySet<string> = new Set(ORDER_TYPES);

/** Percentage change from a to b, or null when either is missing or a is zero. */
export function pctChange(a: number | Decimal | null | undefined, b: number | Decimal | null | undefined): Decimal | null {
  if (a === null || a === undefined || b === null || b === undefined) return null;
  const from = dec(a);
  if (from.isZero()) return null;
  return dec(b).minus(from).div(from).times(100);
}

export function matchesSearch(s: Pick<Security, 'name' | 'ticker'>, search: string): boolean {
  const q = search.trim().toLowerCase();
  return !q || s.name.toLowerCase().includes(q) || s.ticker.toLowerCase().includes(q);
}

/**
 * @param scope accounts in the account filter's scope ("All accounts" = active accounts, §8.4).
 */
export function stopLossRows<T extends Tx, S extends SecurityLike>(input: {
  transactions: readonly T[];
  holdings: readonly Holding[];
  securities: ReadonlyMap<number, S>;
  scope: ReadonlySet<number>;
  filters: Pick<StopLossFilters, 'search' | 'includeInactive'>;
  today: string;
}): StopLossRow<T, S>[] {
  const { transactions, securities, scope, filters, today } = input;
  const avgCost = new Map<string, Decimal>();
  for (const h of input.holdings) if (h.quantity.gt(0)) avgCost.set(holdingKey(h.accountId, h.securityId), h.avgCost);

  const out: StopLossRow<T, S>[] = [];
  for (const order of transactions) {
    if (!ORDER_SET.has(order.type) || order.securityId === null || !scope.has(order.accountId)) continue;
    const security = securities.get(order.securityId);
    if (!security || !matchesSearch(security, filters.search)) continue;
    const st = orderDisplayStatus(order, security.currentPrice, today);
    const live = st.status === 'ACTIVE';
    if (!live && !filters.includeInactive) continue;
    const buyPrice = avgCost.get(holdingKey(order.accountId, order.securityId)) ?? null;
    out.push({
      order,
      security,
      status: st.status,
      expiring: st.expiring,
      // A past order is history; only a live one is "triggered".
      triggered: live && st.triggered,
      executable: live,
      buyPrice,
      pctBuyToCurrent: pctChange(buyPrice, security.currentPrice),
      pctBuyToStop: pctChange(buyPrice, order.price),
      pctCurrentToStop: pctChange(security.currentPrice, order.price),
    });
  }
  return out;
}

/** "/transactions/new?type=STOP_LOSS", with the account when the screen shows one account. */
export function addOrderPath(account: AccountFilter): string {
  return `/transactions/new?type=STOP_LOSS${account === 'ALL' ? '' : `&account=${account}`}`;
}
