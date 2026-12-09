// Pure rules of the commission auto-fill from the account's default fees (owner request,
// 2026-12-07), shared by the transaction form, the option form and the Close option dialog.
import { parseNumberInput } from '../format';

export interface CommissionDefaultState {
  /** The account's default for this trade, or null when the account has no matching fee set. */
  computed: number | null;
  /** The field holds exactly the default: show the "from the account's fees" hint. */
  fromDefaults: boolean;
  /** A default exists and the field differs from it: offer "recalculate from account fees". */
  canRecalc: boolean;
}

export function commissionDefaultState(commission: string, computed: number | null): CommissionDefaultState {
  const typed = parseNumberInput(commission);
  const same = computed !== null && typeof typed === 'number' && typed === computed;
  return { computed, fromDefaults: same, canRecalc: computed !== null && !same };
}

/**
 * The value the field should change to on its own, or null to leave it. Only while `auto` (a new
 * entry whose commission the owner has not typed in) and only when a default exists: an account
 * without a fee set leaves the field as it is.
 */
export function autoCommission(auto: boolean, commission: string, computed: number | null): string | null {
  if (!auto || computed === null) return null;
  return commissionDefaultState(commission, computed).fromDefaults ? null : String(computed);
}

/** Quantity text as the fee rule uses it: empty counts as 0, text that is not a number gives null. */
export function feeQuantity(text: string): number | null {
  const q = parseNumberInput(text);
  return q === undefined ? null : (q ?? 0);
}
