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

export function inDateRange(date: string | null | undefined, range: DateRange): boolean {
  if (!date) return range.from === null && range.to === null;
  const d = date.slice(0, 10);
  return (range.from === null || d >= range.from) && (range.to === null || d <= range.to);
}

export function DateRangeFilter({ value, onChange }: { value: DateRange; onChange: (v: DateRange) => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col text-xs text-slate-600">
        {t('filter.from')}
        <Input type="date" className="w-40" value={value.from ?? ''} onChange={(e) => onChange({ ...value, from: e.target.value || null })} />
      </label>
      <label className="flex flex-col text-xs text-slate-600">
        {t('filter.to')}
        <Input type="date" className="w-40" value={value.to ?? ''} onChange={(e) => onChange({ ...value, to: e.target.value || null })} />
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
      <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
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
  return (
    <Select
      id={id}
      className={className}
      value={value === 'ALL' ? 'ALL' : String(value)}
      onChange={(e) => onChange(e.target.value === 'ALL' ? 'ALL' : Number(e.target.value))}
      aria-label={t('filter.account')}
      data-testid="account-select"
    >
      {includeAll && <option value="ALL">{t('filter.allAccounts')}</option>}
      {ordered.map((a) => (
        <option key={a.id} value={a.id} className={a.isActive ? undefined : 'text-slate-400'}>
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
      <legend className="text-xs text-slate-600">{label}</legend>
      <Input type="number" inputMode="decimal" className="w-24" placeholder={t('filter.min')} value={value.min ?? ''} onChange={(e) => onChange({ ...value, min: parse(e.target.value) })} />
      <Input type="number" inputMode="decimal" className="w-24" placeholder={t('filter.max')} value={value.max ?? ''} onChange={(e) => onChange({ ...value, max: parse(e.target.value) })} />
    </fieldset>
  );
}
