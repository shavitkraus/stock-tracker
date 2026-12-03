// Value display components. Prices of ILA securities are shown in ILS with the agorot value in a
// tooltip (spec §5); this and toMoney() are the only places that convert agorot.
import { AlertTriangle, Hand } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toMoney, type Decimal } from '../../domain/money';
import type { Currency, QuoteUnit } from '../../domain/types';
import type { AccountRow, SecurityRow } from '../../services/appData';
import { formatDateTime, formatMoney, formatPct, formatPrice, formatQuantity } from '../format';
import { cx, Ltr } from './ui';

type Num = number | Decimal | null | undefined;
const isNeg = (v: Num) => v !== null && v !== undefined && (typeof v === 'number' ? v < 0 : v.isNegative() && !v.isZero());

/** Money with currency symbol; negative is red with a minus sign (spec §7.6). */
export function Money({ value, currency, className }: { value: Num; currency: Currency | null; className?: string }) {
  if (value === null || value === undefined) return null;
  return <Ltr className={cx('tabular-nums', isNeg(value) && 'text-red-600', className)}>{formatMoney(value, currency)}</Ltr>;
}

export function Pct({ value, colored = true }: { value: Num; colored?: boolean }) {
  if (value === null || value === undefined) return null;
  return <Ltr className={cx('tabular-nums', colored && isNeg(value) && 'text-red-600')}>{formatPct(value)}</Ltr>;
}

export function Quantity({ value }: { value: Num }) {
  return <Ltr className={cx('tabular-nums', isNeg(value) && 'text-red-600')}>{formatQuantity(value)}</Ltr>;
}

/** A price in its quote unit, displayed in money; ILA shows ILS with agorot in the tooltip. */
export function PriceDisplay({ price, unit, className }: { price: Num; unit: QuoteUnit; className?: string }) {
  const { t } = useTranslation();
  if (price === null || price === undefined) return null;
  const money = toMoney(typeof price === 'number' ? price : price.toNumber(), unit);
  const currency: Currency = unit === 'USD' ? 'USD' : 'ILS';
  const title = unit === 'ILA' ? t('price.agorot', { value: formatPrice(price) }) : undefined;
  return (
    <Ltr className={cx('tabular-nums', isNeg(money) && 'text-red-600', className)}>
      <span title={title}>{`${isNeg(money) ? '-' : ''}${currency === 'USD' ? '$' : '₪'}${formatPrice(money.abs())}`}</span>
    </Ltr>
  );
}

/** Current price of a security with its update time and a warning icon on failure (spec §6.4). */
export function SecurityPrice({ security, showTime = false }: { security: SecurityRow; showTime?: boolean }) {
  const { t } = useTranslation();
  const failed = security.priceStatus === 'FAILED';
  return (
    <span className="inline-flex items-center gap-1">
      {failed && (
        <span title={`${t('price.failed')}: ${security.priceError ?? ''}`} className="text-red-600">
          <AlertTriangle className="size-4" aria-label={t('price.failed')} />
        </span>
      )}
      {security.currentPrice === null ? (
        <span className="text-slate-400">{t('price.never')}</span>
      ) : (
        <PriceDisplay price={security.currentPrice} unit={security.currency} />
      )}
      {showTime && security.priceUpdatedAt && (
        <span className="text-xs text-slate-500">
          <Ltr>{formatDateTime(security.priceUpdatedAt)}</Ltr>
        </span>
      )}
    </span>
  );
}

export function ColorDot({ color, title }: { color: string; title?: string }) {
  return <span className="inline-block size-3 shrink-0 rounded-full border border-black/10" style={{ backgroundColor: color }} title={title} />;
}

/** Account name with its colour chip (spec §9.9). */
export function AccountChip({ account }: { account: AccountRow | undefined }) {
  if (!account) return null;
  return (
    <span className={cx('inline-flex items-center gap-1.5', !account.isActive && 'text-slate-400')}>
      <ColorDot color={account.color} />
      {account.name}
    </span>
  );
}

export function ManualIcon({ title }: { title: string }) {
  return <Hand className="inline size-4 text-slate-600" aria-label={title} />;
}

/** "TICKER — Name" as used by pickers (spec §7.7). */
export function securityLabel(s: Pick<SecurityRow, 'ticker' | 'name'>): string {
  return `${s.ticker} — ${s.name}`;
}
