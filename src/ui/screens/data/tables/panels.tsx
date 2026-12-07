// Filter, column and sort controls of the Data-area table browser. Plain lists of controls so they
// work by keyboard and on a 360 px screen.
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ColumnInfo, SortKey } from '../../../../services/dataArea';
import { Button, Checkbox, IconButton, Input, Select } from '../../../components/ui';
import {
  EMPTY_PREFS,
  FILTER_OPS,
  moveColumn,
  newFilter,
  orderedColumns,
  rangeInputType,
  setHidden,
  visibleColumns,
  type ColumnPrefs,
  type FilterDraft,
  type FilterOp,
} from './grid';

export function FilterPanel({ columns, drafts, onChange }: { columns: readonly ColumnInfo[]; drafts: FilterDraft[]; onChange: (d: FilterDraft[]) => void }) {
  const { t } = useTranslation('dataArea');
  const nextId = drafts.reduce((m, d) => Math.max(m, d.id), 0) + 1;
  const update = (id: number, patch: Partial<FilterDraft>) => onChange(drafts.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-3" data-testid="filter-panel">
      {drafts.length === 0 && <p className="text-sm text-slate-500">{t('tables.noFilters')}</p>}
      {drafts.map((d, i) => {
        const col = columns.find((c) => c.name === d.column);
        const inputType = col ? rangeInputType(col) : 'text';
        const n = i + 1;
        return (
          <div key={d.id} className="flex flex-wrap items-end gap-2 border-b border-slate-100 pb-2 last:border-0 last:pb-0">
            <Select
              className="w-full font-mono sm:w-48"
              dir="ltr"
              aria-label={t('tables.filterColumn', { n })}
              value={d.column}
              onChange={(e) => update(d.id, { column: e.target.value })}
            >
              {columns.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
            </Select>
            <Select className="w-auto" aria-label={t('tables.filterOp', { n })} value={d.op} onChange={(e) => update(d.id, { op: e.target.value as FilterOp })}>
              {FILTER_OPS.map((op) => (
                <option key={op} value={op}>
                  {t(`tables.ops.${op}`)}
                </option>
              ))}
            </Select>
            {(d.op === 'contains' || d.op === 'equals') && (
              <Input
                className="w-full font-mono sm:w-48"
                dir="ltr"
                aria-label={t('tables.filterValue', { n })}
                value={d.value}
                onChange={(e) => update(d.id, { value: e.target.value })}
              />
            )}
            {d.op === 'range' && (
              <>
                <Input
                  type={inputType}
                  className="w-40 font-mono"
                  dir="ltr"
                  aria-label={t('tables.filterMin', { n })}
                  placeholder={t('tables.min')}
                  value={d.min}
                  onChange={(e) => update(d.id, { min: e.target.value })}
                />
                <Input
                  type={inputType}
                  className="w-40 font-mono"
                  dir="ltr"
                  aria-label={t('tables.filterMax', { n })}
                  placeholder={t('tables.max')}
                  value={d.max}
                  onChange={(e) => update(d.id, { max: e.target.value })}
                />
              </>
            )}
            <IconButton label={t('tables.removeFilter', { n })} onClick={() => onChange(drafts.filter((x) => x.id !== d.id))}>
              <X className="size-4" />
            </IconButton>
          </div>
        );
      })}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => onChange([...drafts, newFilter(nextId, columns[0]?.name ?? '')])} disabled={columns.length === 0} data-testid="add-filter">
          <Plus className="size-4" />
          {t('tables.addFilter')}
        </Button>
        {drafts.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => onChange([])}>
            {t('tables.clearFilters')}
          </Button>
        )}
      </div>
    </div>
  );
}

export function ColumnsPanel({ all, prefs, onChange }: { all: readonly string[]; prefs: ColumnPrefs; onChange: (p: ColumnPrefs) => void }) {
  const { t } = useTranslation('dataArea');
  const ordered = orderedColumns(all, prefs);
  const visible = visibleColumns(all, prefs);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-3" data-testid="columns-panel">
      <ul className="flex flex-col">
        {ordered.map((name, i) => {
          const shown = visible.includes(name);
          return (
            <li key={name} className="flex items-center gap-1 border-b border-slate-100 last:border-0">
              <Checkbox
                className="min-w-0 flex-1"
                label={<bdi dir="ltr" className="truncate font-mono">{name}</bdi>}
                checked={shown}
                // The grid keeps at least one column.
                disabled={shown && visible.length === 1}
                onChange={(e) => onChange(setHidden(prefs, name, !e.target.checked))}
              />
              <IconButton label={t('tables.moveUp', { name })} disabled={i === 0} onClick={() => onChange(moveColumn(all, prefs, name, -1))}>
                <ArrowUp className="size-4" />
              </IconButton>
              <IconButton label={t('tables.moveDown', { name })} disabled={i === ordered.length - 1} onClick={() => onChange(moveColumn(all, prefs, name, 1))}>
                <ArrowDown className="size-4" />
              </IconButton>
            </li>
          );
        })}
      </ul>
      <div>
        <Button size="sm" variant="ghost" onClick={() => onChange({ ...EMPTY_PREFS, sort: prefs.sort })}>
          {t('tables.resetColumns')}
        </Button>
      </div>
    </div>
  );
}

/** The active sort keys as chips: flip a direction, remove a key, clear all. */
export function SortBar({ sort, onChange }: { sort: SortKey[]; onChange: (s: SortKey[]) => void }) {
  const { t } = useTranslation('dataArea');
  if (sort.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1 text-sm" role="group" aria-label={t('tables.sort')}>
      <span className="text-slate-600">{t('tables.sort')}:</span>
      {sort.map((s, i) => (
        <span key={s.column} className="inline-flex items-center rounded-full border border-slate-300 bg-white ps-1">
          <button
            type="button"
            className="inline-flex min-h-9 items-center gap-1 rounded-full px-2"
            onClick={() => onChange(sort.map((x) => (x.column === s.column ? { ...x, dir: x.dir === 'asc' ? 'desc' : 'asc' } : x)))}
            title={t('tables.flipSort')}
          >
            <span className="text-xs text-slate-500">{i + 1}.</span>
            <bdi dir="ltr" className="font-mono">{s.column}</bdi>
            {s.dir === 'asc' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />}
            <span className="sr-only">{t(`tables.${s.dir}`)}</span>
          </button>
          <IconButton label={t('tables.removeSort', { name: s.column })} className="rounded-full" onClick={() => onChange(sort.filter((x) => x.column !== s.column))}>
            <X className="size-3.5" />
          </IconButton>
        </span>
      ))}
      {sort.length > 1 && (
        <Button size="sm" variant="ghost" onClick={() => onChange([])}>
          {t('tables.clearSort')}
        </Button>
      )}
    </div>
  );
}
