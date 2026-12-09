import type { Decimal } from '../../../domain/money';
import { Money } from '../../components/display';

/** Realised P/L in USD: pine with + and an arrow when positive, brick with − when negative (SPEC_ADDENDUM §D.2). */
export function PlMoney({ value, className }: { value: Decimal | number | null | undefined; className?: string }) {
  if (value === null || value === undefined) return null;
  return <Money value={value} currency="USD" change className={className} />;
}
