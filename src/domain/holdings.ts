// Holdings per account and security with the moving weighted average cost (spec §8.2).
import { sortChrono } from './chrono';
import { dec, ZERO, type Decimal } from './money';
import type { Tx } from './types';

export interface Holding {
  accountId: number;
  securityId: number;
  quantity: Decimal;
  /** Average cost per unit, in the security's quote unit. */
  avgCost: Decimal;
  /** Date of the BUY that opened the current position. */
  firstEntryDate: string;
}

export interface IntegrityViolation {
  accountId: number;
  securityId: number;
  /** The transaction at which the running quantity first went negative. */
  txId: number;
  date: string;
  /** Running quantity right after that transaction (negative). */
  quantityAfter: Decimal;
}

export const holdingKey = (accountId: number, securityId: number) => `${accountId}:${securityId}`;

/** A running position: quantity and moving-average cost (quote unit). */
export interface Position {
  quantity: Decimal;
  avgCost: Decimal;
  firstEntryDate: string | null;
}

function isTrade(tx: Tx): tx is Tx & { securityId: number } {
  return (tx.type === 'BUY' || tx.type === 'SELL') && tx.securityId !== null;
}

/** The position before any trade. */
export const emptyPosition = (): Position => ({ quantity: ZERO, avgCost: ZERO, firstEntryDate: null });

/**
 * Applies one trade (BUY or SELL) to a position (moving weighted average, spec §8.2). Returns the
 * new position. Exported so the activity report shows exactly the running figures behind holdings.
 */
export function applyTrade(pos: Position, tx: Tx): Position {
  const qty = dec(tx.quantity);
  if (tx.type === 'BUY') {
    const total = pos.quantity.plus(qty);
    const avgCost = total.isZero()
      ? ZERO
      : pos.quantity.times(pos.avgCost).plus(qty.times(dec(tx.price))).div(total);
    return { quantity: total, avgCost, firstEntryDate: pos.quantity.gt(0) ? pos.firstEntryDate : tx.tradeDate };
  }
  const remaining = pos.quantity.minus(qty);
  // The average does not change on a sale; it resets when the position closes.
  if (remaining.isZero()) return { quantity: ZERO, avgCost: ZERO, firstEntryDate: null };
  return { ...pos, quantity: remaining };
}

function groupTrades(txs: readonly Tx[]): Map<string, Tx[]> {
  const groups = new Map<string, Tx[]>();
  for (const tx of txs) {
    if (!isTrade(tx)) continue;
    const key = holdingKey(tx.accountId, tx.securityId);
    let list = groups.get(key);
    if (!list) groups.set(key, (list = []));
    list.push(tx);
  }
  return groups;
}

/** Current holdings (quantity > 0 only), keyed by `accountId:securityId`. */
export function computeHoldings(txs: readonly Tx[]): Map<string, Holding> {
  const result = new Map<string, Holding>();
  for (const [key, trades] of groupTrades(txs)) {
    let pos: Position = emptyPosition();
    for (const tx of sortChrono(trades)) pos = applyTrade(pos, tx);
    if (pos.quantity.gt(0)) {
      const first = trades[0]!;
      result.set(key, {
        accountId: first.accountId,
        securityId: first.securityId!,
        quantity: pos.quantity,
        avgCost: pos.avgCost,
        firstEntryDate: pos.firstEntryDate!,
      });
    }
  }
  return result;
}

/** Every account+security whose running quantity goes negative at some point (spec §8.2). */
export function findIntegrityViolations(txs: readonly Tx[]): IntegrityViolation[] {
  const violations: IntegrityViolation[] = [];
  for (const trades of groupTrades(txs).values()) {
    let qty = ZERO;
    for (const tx of sortChrono(trades)) {
      qty = tx.type === 'BUY' ? qty.plus(dec(tx.quantity)) : qty.minus(dec(tx.quantity));
      if (qty.lt(0)) {
        violations.push({
          accountId: tx.accountId,
          securityId: tx.securityId!,
          txId: tx.id,
          date: tx.tradeDate,
          quantityAfter: qty,
        });
        break;
      }
    }
  }
  return violations;
}

/** Quantity held in an account at the end of the history, optionally ignoring one transaction. */
export function quantityHeld(txs: readonly Tx[], accountId: number, securityId: number, excludeTxId?: number): Decimal {
  let qty = ZERO;
  for (const tx of txs) {
    if (!isTrade(tx) || tx.accountId !== accountId || tx.securityId !== securityId || tx.id === excludeTxId) continue;
    qty = tx.type === 'BUY' ? qty.plus(dec(tx.quantity)) : qty.minus(dec(tx.quantity));
  }
  return qty;
}
