import { dec, type Decimal } from '../../../domain/money';
import { Money } from '../../components/display';
import { cx } from '../../components/ui';

/** Realised P/L in USD: green when positive, red with a minus when negative (SPEC_ADDENDUM §D.2). */
export function PlMoney({ value, className }: { value: Decimal | number | null | undefined; className?: string }) {
  if (value === null || value === undefined) return null;
  const positive = dec(value).gt(0);
  return <Money value={value} currency="USD" className={cx(positive && 'text-emerald-700', className)} />;
}
