// Filter controls shared by the screens.
import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { addMonths, nowInJerusalem } from '../../domain/dates';
import type { AccountFilter } from '../../domain/types';
import type { AccountRow } from '../../services/appData';
import { Button, Input, Select } from './ui';

export interface DateRange {
  from: string | null;
  to: string | null;
}

/** Default date filter: one month back until today (spec §7.3). */
export function defaultDateRange(): DateRange {
  const today = nowInJerusalem().date;
  return { from: addMonths(today, -1), to: today };
}

/**
 * Stored instead of a date for an end that should keep following today. Without it, a saved
 * filter froze its "to" at the day the owner first changed the other end.
 */
export const TODAY = 'today';

/** The range with the "today" marker replaced by today's date in Israel. */
export function resolveRange(range: DateRange, today: string = nowInJerusalem().date): DateRange {
  return { from: range.from === TODAY ? today : range.from, to: range.to === TODAY ? today : range.to };
}

export function inDateRange(date: string | null | undefined, range: DateRange): boolean {
  const r = resolveRange(range);
  if (!date) return r.from === null && r.to === null;
  const d = date.slice(0, 10);
  return (r.from === null || d >= r.from) && (r.to === null || d <= r.to);
}

export function DateRangeFilter({ value, onChange }: { value: DateRange; onChange: (v: DateRange) => void }) {
  const { t } = useTranslation();
  const today = nowInJerusalem().date;
  const shown = resolveRange(value, today);
  // An end set to today is stored as the marker, so it keeps rolling forward on later days.
  const emit = (next: DateRange) => onChange({ from: next.from, to: next.to === today ? TODAY : next.to });
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
        {t('filter.from')}
        <Input type="date" className="w-40" value={shown.from ?? ''} onChange={(e) => emit({ ...shown, from: e.target.value || null })} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium text-slate-600">
        {t('filter.to')}
        <Input type="date" className="w-40" value={shown.to ?? ''} onChange={(e) => emit({ ...shown, to: e.target.value || null })} />
      </label>
      <Button size="md" variant="ghost" onClick={() => onChange({ from: null, to: null })}>
        {t('filter.allDates')}
      </Button>
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const { t } = useTranslation();
  return (
    <label className="relative block w-full sm:w-64">
      <span className="sr-only">{placeholder ?? t('filter.search')}</span>
      <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-500" aria-hidden="true" />
      <Input type="search" className="ps-9" placeholder={placeholder ?? t('filter.search')} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** Account selector: "All accounts" or one; inactive accounts listed last and greyed (spec §7.1). */
export function AccountSelect({
  accounts,
  value,
  onChange,
  includeAll = true,
  className,
  id,
}: {
  accounts: readonly AccountRow[];
  value: AccountFilter;
  onChange: (v: AccountFilter) => void;
  includeAll?: boolean;
  className?: string;
  id?: string;
}) {
  const { t } = useTranslation();
  const ordered = [...accounts.filter((a) => a.isActive), ...accounts.filter((a) => !a.isActive)];
  // The chosen account's colour as a stripe at the start edge, as on rows and chips.
  const selected = value === 'ALL' ? undefined : accounts.find((a) => a.id === value);
  return (
    <Select
      id={id}
      className={className}
      style={selected ? { borderInlineStartWidth: 3, borderInlineStartColor: selected.color } : undefined}
      value={value === 'ALL' ? 'ALL' : String(value)}
      onChange={(e) => onChange(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))}
      aria-label={t('filter.account')}
      data-testid="account-select"
    >
      {includeAll && <option value="ALL">{t('filter.allAccounts')}</option>}
      {ordered.map((a) => (
        <option key={a.id} value={a.id} className={a.isActive ? undefined : 'text-slate-500'}>
          {a.name}
          {a.isActive ? '' : ` (${t('filter.inactive')})`}
        </option>
      ))}
    </Select>
  );
}

/** Min/max numeric range inputs. */
export function NumberRange({
  label,
  value,
  onChange,
}: {
  label: string;
  value: { min: number | null; max: number | null };
  onChange: (v: { min: number | null; max: number | null }) => void;
}) {
  const { t } = useTranslation();
  const parse = (s: string) => (s.trim() === '' || !Number.isFinite(Number(s)) ? null : Number(s));
  return (
    <fieldset className="flex items-end gap-1">
      <legend className="mb-1 text-xs font-medium text-slate-600">{label}</legend>
      <Input type="number" inputMode="decimal" className="w-24" placeholder={t('filter.min')} value={value.min ?? ''} onChange={(e) => onChange({ ...value, min: parse(e.target.value) })} />
      <Input type="number" inputMode="decimal" className="w-24" placeholder={t('filter.max')} value={value.max ?? ''} onChange={(e) => onChange({ ...value, max: parse(e.target.value) })} />
    </fieldset>
  );
}
