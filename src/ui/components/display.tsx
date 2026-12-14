// Value display components. Prices of ILA securities are shown in ILS with the agorot value in a
// tooltip (spec §5); this and toMoney() are the only places that convert agorot.
//
// Colour carries meaning here (docs/DESIGN_PLAN.md): every amount whose currency is known takes its
// currency colour (₪ indigo, $ ochre); a change (gain / loss) takes pine or brick and always shows
// a sign and an arrow as well, so colour is never the only signal.
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Check, ChevronLeft, ChevronRight, Hand, Minus, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { moneyCurrencyOf, toMoney, type Decimal } from '../../domain/money';
import type { Currency, QuoteUnit } from '../../domain/types';
import type { AccountRow, SecurityRow } from '../../services/appData';
import { formatDate, formatDateTime, formatMoney, formatPct, formatPrice, formatQuantity } from '../format';
import { cx, Ltr } from './ui';

type Num = number | Decimal | null | undefined;
const isNeg = (v: Num) => v !== null && v !== undefined && (typeof v === 'number' ? v < 0 : v.isNegative() && !v.isZero());
const isPos = (v: Num) => v !== null && v !== undefined && (typeof v === 'number' ? v > 0 : v.isPositive() && !v.isZero());

/** Text colour of an amount in a currency (AA on white, mist and the light tints). */
export const CURRENCY_TEXT: Record<Currency, string> = { ILS: 'text-shekel', USD: 'text-dollar-text' };

/** Sign of a change: 1 gain, -1 loss, 0 none. */
function direction(v: Num): -1 | 0 | 1 {
  return isPos(v) ? 1 : isNeg(v) ? -1 : 0;
}

/** Arrow and colour for a gain or a loss; the sign is part of the text. */
function ChangeMark({ dir, children, className }: { dir: -1 | 0 | 1; children: ReactNode; className?: string }) {
  const Arrow = dir > 0 ? ArrowUpRight : ArrowDownRight;
  return (
    <Ltr className={cx('inline-flex items-center gap-0.5 tabular-nums', dir > 0 && 'text-gain', dir < 0 && 'text-loss', className)}>
      {dir !== 0 && <Arrow className="size-3.5 shrink-0 [td_&]:hidden" aria-hidden="true" />}
      <span>{children}</span>
    </Ltr>
  );
}

/**
 * Money with currency symbol in its currency colour; negative is brick with a minus sign
 * (spec §7.6). `change` shows the amount as a gain / loss: +/− sign, arrow, pine / brick.
 */
export function Money({
  value,
  currency,
  className,
  change = false,
  neutral = false,
}: {
  value: Num;
  currency: Currency | null;
  className?: string;
  change?: boolean;
  /** No colour: the sign is a direction, not a loss (cost and value of a sold option). */
  neutral?: boolean;
}) {
  if (value === null || value === undefined) return null;
  const text = formatMoney(value, currency);
  if (change) {
    const dir = direction(value);
    return (
      <ChangeMark dir={dir} className={className}>
        {dir > 0 ? `+${text}` : text}
      </ChangeMark>
    );
  }
  return (
    <Ltr className={cx('tabular-nums', !neutral && (isNeg(value) ? 'text-loss' : currency && CURRENCY_TEXT[currency]), className)}>{text}</Ltr>
  );
}

/** A percentage; negative is brick. `change` adds the +/− sign, an arrow and pine for gains. */
export function Pct({ value, colored = true, change = false }: { value: Num; colored?: boolean; change?: boolean }) {
  if (value === null || value === undefined) return null;
  const text = formatPct(value);
  if (change) {
    const dir = direction(value);
    return <ChangeMark dir={dir}>{dir > 0 ? `+${text}` : text}</ChangeMark>;
  }
  return <Ltr className={cx('tabular-nums', colored && isNeg(value) && 'text-loss')}>{text}</Ltr>;
}

/** A quantity; negative is brick. `position`: a bought one is pine, as on the broker's screen. */
export function Quantity({ value, position = false }: { value: Num; position?: boolean }) {
  return <Ltr className={cx('tabular-nums', isNeg(value) ? 'text-loss' : position && 'text-gain')}>{formatQuantity(value)}</Ltr>;
}

/** A price in its quote unit, displayed in money; ILA shows ILS with agorot in the tooltip. */
export function PriceDisplay({ price, unit, className }: { price: Num; unit: QuoteUnit; className?: string }) {
  const { t } = useTranslation();
  if (price === null || price === undefined) return null;
  const money = toMoney(typeof price === 'number' ? price : price.toNumber(), unit);
  const currency: Currency = unit === 'USD' ? 'USD' : 'ILS';
  const title = unit === 'ILA' ? t('price.agorot', { value: formatPrice(price) }) : undefined;
  return (
    <Ltr className={cx('tabular-nums', isNeg(money) ? 'text-loss' : CURRENCY_TEXT[currency], className)}>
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
        <span title={`${t('price.failed')}: ${security.priceError ?? ''}`} className="text-loss">
          <AlertTriangle className="size-4" aria-label={t('price.failed')} />
        </span>
      )}
      {security.currentPrice === null ? (
        <span className="text-slate-500">{t('price.never')}</span>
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

/**
 * Account name with its colour (spec §9.9): a 3 px stripe at the start edge, so a mixed list reads
 * by account at a glance. `dot` gives the compact form where a stripe does not fit.
 */
export function AccountChip({ account, dot = false }: { account: AccountRow | undefined; dot?: boolean }) {
  if (!account) return null;
  if (dot) {
    return (
      <span className={cx('inline-flex items-center gap-1.5', !account.isActive && 'text-slate-500')}>
        <ColorDot color={account.color} />
        {account.name}
      </span>
    );
  }
  return (
    <span
      className={cx('inline-flex items-center border-s-[3px] ps-2 leading-5 whitespace-normal', !account.isActive && 'text-slate-500')}
      style={{ borderInlineStartColor: account.color }}
    >
      {account.name}
    </span>
  );
}

export function ManualIcon({ title }: { title: string }) {
  return <Hand className="inline size-4 text-slate-600" aria-label={title} />;
}

/** Where a price comes from, as a small icon: a hand for manual, arrows for the automatic update. */
export function PriceSourceIcon({ manual, title }: { manual: boolean; title: string }) {
  const Icon = manual ? Hand : RefreshCw;
  return (
    <span title={title} className="inline-flex shrink-0">
      <Icon className="size-3.5 text-slate-500" aria-label={title} role="img" />
    </span>
  );
}

/** Splits a dd/MM/yyyy HH:mm string into its date and time. */
export function splitDateTime(text: string): { date: string; time: string } {
  const cut = text.indexOf(' ');
  return cut > 0 ? { date: text.slice(0, cut), time: text.slice(cut + 1) } : { date: text, time: '' };
}

/**
 * A date and time in one table cell, on two lines: the date, then the time in small grey type.
 * Takes an ISO timestamp (shown in Jerusalem time), a separate date (YYYY-MM-DD) and time, or
 * an already formatted "date time" `text`. `extra` sits after the date (e.g. a source icon).
 */
export function DateTimeCell({
  iso,
  date,
  time,
  text,
  extra,
  title,
}: {
  iso?: string | null;
  date?: string | null;
  time?: string | null;
  text?: string;
  extra?: ReactNode;
  title?: string;
}) {
  const parts = text !== undefined ? splitDateTime(text) : iso ? splitDateTime(formatDateTime(iso)) : { date: formatDate(date), time: time ?? '' };
  if (!parts.date && !parts.time && !extra) return null;
  return (
    <span className="inline-flex flex-col leading-tight whitespace-nowrap" title={title}>
      <span className="inline-flex items-center gap-1">
        {parts.date && <Ltr className="tabular-nums">{parts.date}</Ltr>}
        {extra}
      </span>
      {parts.time && <Ltr className="text-xs text-slate-500 tabular-nums">{parts.time}</Ltr>}
    </span>
  );
}

/**
 * Ticker and name in one cell: the ticker bold on the first line (LTR), the name below in small
 * type, up to two lines, with the full name in the tooltip. `ticker` may be a link.
 */
export function SecurityCell({ ticker, name, className }: { ticker: ReactNode; name: string | null | undefined; className?: string }) {
  return (
    <span className={cx('flex flex-col leading-tight', className)}>
      <Ltr className="font-semibold">{ticker}</Ltr>
      {name && (
        <span className="line-clamp-2 w-max max-w-48 text-xs whitespace-normal text-slate-600" title={name}>
          {name}
        </span>
      )}
    </span>
  );
}

/**
 * Currency as its short symbol in the currency colour (₪, $); the full word in the tooltip. An
 * agorot-priced (ILA) security shows ₪ like any shekel one: agorot is a storage unit only and
 * prices are displayed in shekels (owner, 2026-12-10).
 */
export function CurrencySymbol({ currency }: { currency: QuoteUnit | null | undefined }) {
  const { t } = useTranslation();
  if (!currency) return null;
  const shown = moneyCurrencyOf(currency);
  const word = t(`common:currency.${shown}`);
  return (
    <span className={cx('font-medium', CURRENCY_TEXT[shown])} title={word} aria-label={word} role="img">
      {t(`common:currencySymbol.${shown}`)}
    </span>
  );
}

/** A yes / no value as a check mark or a dash, with the word for screen readers and the tooltip. */
export function YesNo({ value }: { value: boolean }) {
  const { t } = useTranslation();
  const word = value ? t('common:table.yes') : t('common:table.no');
  const Icon = value ? Check : Minus;
  return (
    <span title={word} className="inline-flex">
      <Icon className={cx('size-4', value ? 'text-gain' : 'text-slate-400')} aria-label={word} role="img" />
    </span>
  );
}

/** "TICKER — Name" as used by pickers (spec §7.7). */
export function securityLabel(s: Pick<SecurityRow, 'ticker' | 'name'>): string {
  return `${s.ticker} — ${s.name}`;
}

/**
 * A quiet row of figures: one container, hairline dividers between the figures (they wrap on
 * narrow screens and the dividers follow).
 */
export function StatStrip({ children, className, testId }: { children: ReactNode; className?: string; testId?: string }) {
  return (
    <div className={cx('flex flex-wrap gap-px overflow-hidden rounded-lg border border-line bg-line', className)} data-testid={testId}>
      {children}
    </div>
  );
}

/** One figure of a StatStrip; with `to` the whole figure is a link. */
export function Stat({ label, to, children, testId }: { label: ReactNode; to?: string; children: ReactNode; testId?: string }) {
  const { i18n } = useTranslation();
  const Arrow = i18n.dir() === 'rtl' ? ChevronLeft : ChevronRight;
  const body = (
    <>
      <span className="flex items-center gap-1 text-sm text-slate-600">
        <span>{label}</span>
        {to && <Arrow className="size-4 shrink-0 text-slate-400" aria-hidden="true" />}
      </span>
      <span className="tabular mt-0.5 flex flex-col gap-0.5">{children}</span>
    </>
  );
  const base = 'flex min-w-[10rem] flex-1 flex-col bg-white px-4 py-3';
  return to ? (
    <Link to={to} className={cx(base, 'transition-colors hover:bg-petrol-50 focus-visible:-outline-offset-2')} data-testid={testId}>
      {body}
    </Link>
  ) : (
    <div className={base} data-testid={testId}>
      {body}
    </div>
  );
}
