// Probable-duplicate rule (spec §8.8). Imports compare source_hash first (done in the import service).
import { dec } from './money';
import { CASH_TYPES, type Tx } from './types';

type Comparable = Pick<
  Tx,
  'accountId' | 'tradeDate' | 'tradeTime' | 'type' | 'securityId' | 'quantity' | 'currency' | 'amount'
> &
  Partial<Pick<Tx, 'fxFromCurrency' | 'fxFromAmount' | 'resetCashIls' | 'resetCashUsd'>>;

const isCashType = (t: Tx['type']) => (CASH_TYPES as readonly string[]).includes(t);
const sameNumber = (a: number | null | undefined, b: number | null | undefined) =>
  a === null || a === undefined || b === null || b === undefined ? (a ?? null) === (b ?? null) : dec(a).eq(b);

export function isProbableDuplicate(a: Comparable, b: Comparable): boolean {
  if (a.accountId !== b.accountId || a.tradeDate !== b.tradeDate || a.type !== b.type) return false;
  if (a.tradeTime !== null && b.tradeTime !== null && a.tradeTime !== b.tradeTime) return false;
  if (isCashType(a.type)) return a.currency === b.currency && sameNumber(a.amount, b.amount);
  // Not named in §8.8; compared by their own amounts so different conversions / resets never collide.
  if (a.type === 'FX_CONVERSION') {
    return (a.fxFromCurrency ?? null) === (b.fxFromCurrency ?? null) && sameNumber(a.fxFromAmount, b.fxFromAmount);
  }
  if (a.type === 'ACCOUNT_RESET') {
    return sameNumber(a.resetCashIls, b.resetCashIls) && sameNumber(a.resetCashUsd, b.resetCashUsd);
  }
  return a.securityId === b.securityId && sameNumber(a.quantity, b.quantity);
}
