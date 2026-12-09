// The commission field's link to the account's default fees: a short hint when the value came
// from them, otherwise a "recalculate from account fees" control. Plus the auto-fill hook.
import { Calculator } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { Currency } from '../../domain/types';
import { autoCommission, commissionDefaultState } from './commissionRules';
import { Money } from './display';
import { Button } from './ui';

/**
 * Keeps the commission at the account default while `auto` (a new entry the owner has not typed
 * the commission of); recomputes whenever the default changes (account, currency, quantity…).
 */
export function useAutoCommission(auto: boolean, commission: string, computed: number | null, setCommission: (v: string) => void): void {
  useEffect(() => {
    const next = autoCommission(auto, commission, computed);
    if (next !== null) setCommission(next);
    // setCommission is a new function every render; the inputs above decide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auto, commission, computed]);
}

/** Goes in the commission Field's hint. Renders nothing when the account has no matching fee set. */
export function CommissionDefaultNote({
  commission,
  computed,
  currency,
  onRecalc,
  testId,
}: {
  commission: string;
  computed: number | null;
  currency: Currency;
  onRecalc: () => void;
  testId: string;
}) {
  const { t } = useTranslation('common');
  const state = commissionDefaultState(commission, computed);
  if (state.fromDefaults) {
    return (
      <span className="inline-flex items-center gap-1 text-petrol-700" data-testid={`${testId}-from-defaults`}>
        <Calculator className="size-3.5 shrink-0" aria-hidden="true" />
        {t('fees.fromDefaults')}
      </span>
    );
  }
  if (!state.canRecalc) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="-ms-1.5 gap-1 px-1.5 text-xs text-petrol-700"
      onClick={onRecalc}
      title={t('fees.recalcTitle')}
      data-testid={`${testId}-recalc`}
    >
      <Calculator className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{t('fees.recalc')}</span>
      <Money value={state.computed} currency={currency} />
    </Button>
  );
}
