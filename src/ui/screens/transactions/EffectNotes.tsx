// What a save or delete did besides the row itself (spec §8.6 orphan rule, §8.1 negative cash).
import { useTranslation } from 'react-i18next';
import type { Currency } from '../../../domain/types';
import { formatMoney, formatQuantity } from '../../format';
import type { EffectNote } from './txForm';

export function EffectNoteList({ notes }: { notes: readonly EffectNote[] }) {
  const { t } = useTranslation('transactions');
  if (notes.length === 0) return null;
  return (
    <ul className="mt-1 list-inside list-disc" data-testid="tx-effects">
      {notes.map((n, i) => {
        let text: string;
        if (n.key === 'negativeCash') {
          const currency = String(n.params?.currency) as Currency;
          text = t('common:common.negativeCash', {
            currency: t(`common:currency.${currency}`),
            amount: formatMoney(Number(n.params?.amount), currency),
          });
        } else if (n.key === 'effects.reducedOrder') {
          text = t(n.key, { from: formatQuantity(Number(n.params?.from)), to: formatQuantity(Number(n.params?.to)) });
        } else {
          text = t(n.key, { ...n.params });
        }
        return (
          <li key={i} className={n.kind === 'warning' ? 'font-medium text-red-700' : undefined}>
            {text}
          </li>
        );
      })}
    </ul>
  );
}
