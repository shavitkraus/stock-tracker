// Display formats (spec §7.6, §3.2). Screens never format numbers or dates themselves.
import type { Decimal } from '../domain/money';
import type { Currency } from '../domain/types';

type Num = number | Decimal | null | undefined;

const toNumber = (v: Num): number | null => (v === null || v === undefined ? null : typeof v === 'number' ? v : v.toNumber());

const SYMBOL: Record<Currency, string> = { ILS: '₪', USD: '$' };

const money2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const pct2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "-$1,234.50" / "₪1,234.50". Minus first; the component paints negatives red. */
export function formatMoney(value: Num, currency: Currency | null): string {
  const n = toNumber(value);
  if (n === null) return '';
  const sign = n < 0 ? '-' : '';
  return `${sign}${currency ? SYMBOL[currency] : ''}${money2.format(Math.abs(n))}`;
}

/** Plain number with 2 decimals and separators, no symbol. */
export function formatAmount(value: Num): string {
  const n = toNumber(value);
  return n === null ? '' : money2.format(n);
}

/** Up to 6 decimals, trailing zeros trimmed. */
export function formatQuantity(value: Num): string {
  const n = toNumber(value);
  return n === null ? '' : qtyFmt.format(n);
}

/** A price in its own unit: 2–4 decimals for display. */
export function formatPrice(value: Num, decimals = 4): string {
  const n = toNumber(value);
  if (n === null) return '';
  return new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: decimals }).format(n);
}

export function formatPct(value: Num): string {
  const n = toNumber(value);
  return n === null ? '' : `${pct2.format(n)}%`;
}

export function formatRate(value: Num): string {
  const n = toNumber(value);
  return n === null ? '' : new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n);
}

/** YYYY-MM-DD → dd/MM/yyyy. */
export function formatDate(date: string | null | undefined): string {
  if (!date) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : date;
}

const jerusalem = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** ISO timestamp → dd/MM/yyyy HH:mm in Asia/Jerusalem. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = Object.fromEntries(jerusalem.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

/** Short form for the header indicator: dd/MM HH:mm. */
export function formatShortDateTime(iso: string | null | undefined): string {
  const full = formatDateTime(iso);
  return full ? `${full.slice(0, 5)} ${full.slice(11)}` : '';
}

/** Parses a user-typed number: separators and spaces removed; '' → null; NaN → undefined. */
export function parseNumberInput(text: string): number | null | undefined {
  const t = text.replace(/[,\s₪$]/g, '');
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}
