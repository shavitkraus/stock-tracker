import type { TFunction } from 'i18next';
import type { TxType } from '../domain/types';

const isRefund = (type: TxType, amount: number | null | undefined) => (type === 'TAX' || type === 'FEE') && (amount ?? 0) < 0;

/** The amount to show beside the type: a refund is named as one, so its minus is dropped. */
export const shownAmount = (type: TxType | null, amount: number): number => (type && isRefund(type, amount) ? -amount : amount);

/** Name of a transaction type; a tax or fee with a negative amount is a refund. */
export function txTypeLabel(t: TFunction, type: TxType, amount: number | null | undefined): string {
  return isRefund(type, amount) ? t(`common:txRefund.${type}`) : t(`common:txType.${type}`);
}
