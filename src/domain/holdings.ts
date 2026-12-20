// Holdings per account and security with the moving weighted average cost (spec §8.2).
// A short position (SPEC_ADDENDUM §N) has a negative quantity; its average is the average sale price.
import { sortChrono } from './chrono';
import { dec, ZERO, type Decimal } from './money';
import type { Tx } from './types';

export interface Holding {
  accountId: number;
  securityId: number;
  quantity: Decimal;
  /** Average cost per unit, in the security's quote unit. */
  avgCost: Decimal;
  /** Date of the BUY (short position: the SELL) that opened the current position. */
  firstEntryDate: string;
}

export interface IntegrityViolation {
  accountId: number;
  securityId: number;
  /** The transaction at which the running quantity first went negative without being a short sale. */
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
  /** Below zero because of a short sale, not because of missing history or a forced save. */
  isShort?: boolean;
}

/** Held or sold short. A quantity below zero without a short sale is a gap in the records, not a position. */
export const isOpenPosition = (pos: Position): boolean => pos.quantity.gt(0) || (pos.quantity.lt(0) && pos.isShort === true);

function isTrade(tx: Tx): tx is Tx & { securityId: number } {
  return (tx.type === 'BUY' || tx.type === 'SELL') && tx.securityId !== null;
}

/** The position before any trade. */
export const emptyPosition = (): Position => ({ quantity: ZERO, avgCost: ZERO, firstEntryDate: null });

/**
 * Applies one trade (BUY or SELL) to a position (moving weighted average, spec §8.2). Returns the
 * new position. Exported so the activity report shows exactly the running figures behind holdings.
 * The same rule both ways: a trade that enlarges the position moves its average, one that reduces
 * it does not, and one that crosses zero opens a new position at its own price.
 */
export function applyTrade(pos: Position, tx: Tx): Position {
  const change = tx.type === 'BUY' ? dec(tx.quantity) : dec(tx.quantity).neg();
  const price = dec(tx.price);
  const quantity = pos.quantity.plus(change);
  if (quantity.isZero()) return emptyPosition();
  const isShort = quantity.isNegative() && (pos.isShort === true || tx.isShort === true);
  if (pos.quantity.isZero()) return { quantity, avgCost: price, firstEntryDate: tx.tradeDate, isShort };
  if (pos.quantity.isNegative() === change.isNegative()) {
    return { ...pos, isShort, quantity, avgCost: pos.quantity.times(pos.avgCost).plus(change.times(price)).div(quantity) };
  }
  if (quantity.isNegative() === pos.quantity.isNegative()) return { ...pos, isShort, quantity };
  return { quantity, avgCost: price, firstEntryDate: tx.tradeDate, isShort };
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

/** Current holdings (a short position has a negative quantity), keyed by `accountId:securityId`. */
export function computeHoldings(txs: readonly Tx[]): Map<string, Holding> {
  const result = new Map<string, Holding>();
  for (const [key, trades] of groupTrades(txs)) {
    let pos: Position = emptyPosition();
    for (const tx of sortChrono(trades)) pos = applyTrade(pos, tx);
    if (isOpenPosition(pos)) {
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

/**
 * Every account+security whose running quantity goes negative at some point (spec §8.2). Only a
 * sale marked as short may take it below zero (or further below); any other sale may not.
 */
export function findIntegrityViolations(txs: readonly Tx[]): IntegrityViolation[] {
  const violations: IntegrityViolation[] = [];
  for (const trades of groupTrades(txs).values()) {
    let qty = ZERO;
    for (const tx of sortChrono(trades)) {
      qty = tx.type === 'BUY' ? qty.plus(dec(tx.quantity)) : qty.minus(dec(tx.quantity));
      if (qty.lt(0) && tx.type === 'SELL' && !tx.isShort) {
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
