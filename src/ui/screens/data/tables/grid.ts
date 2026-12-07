// Pure state of the Data-area table browser (spec §11.1): per-column filters as the owner types
// them, column order / visibility / sort remembered per table, multi-column sort.
import type { ColumnFilter, DataValues, SortKey } from '../../../../services/dataArea';

export type FilterOp = ColumnFilter['op'];
export const FILTER_OPS: readonly FilterOp[] = ['contains', 'equals', 'range', 'isNull', 'notNull'];

/** One filter row of the filter panel, as typed (strings; empty = not set yet). */
export interface FilterDraft {
  id: number;
  column: string;
  op: FilterOp;
  value: string;
  min: string;
  max: string;
}

export function newFilter(id: number, column: string, op: FilterOp = 'contains', value = ''): FilterDraft {
  return { id, column, op, value, min: '', max: '' };
}

/**
 * The filters to send to readTable. Rows still being typed (no value, a range with neither end)
 * and columns the table no longer has are left out, so the grid never fails on them.
 */
export function buildFilters(drafts: readonly FilterDraft[], columns: readonly string[]): ColumnFilter[] {
  const out: ColumnFilter[] = [];
  for (const d of drafts) {
    if (!columns.includes(d.column)) continue;
    switch (d.op) {
      case 'contains':
      case 'equals':
        if (d.value !== '') out.push({ column: d.column, op: d.op, value: d.value });
        break;
      case 'range': {
        const min = d.min.trim();
        const max = d.max.trim();
        if (min || max) out.push({ column: d.column, op: 'range', min: min || null, max: max || null });
        break;
      }
      case 'isNull':
      case 'notNull':
        out.push({ column: d.column, op: d.op });
        break;
    }
  }
  return out;
}

export const isNumericType = (type: string): boolean => /INT|REAL|FLOA|DOUB|NUM|DEC/i.test(type);

/** Columns holding a date or a timestamp by this schema's naming (trade_date, created_at, ts …). */
export const isDateColumn = (name: string): boolean => /(^|_)(date|ts)$|_at$/.test(name);

/** Input type for a range filter on this column. */
export function rangeInputType(column: { name: string; type: string }): 'number' | 'date' | 'text' {
  if (isNumericType(column.type)) return 'number';
  if (isDateColumn(column.name)) return 'date';
  return 'text';
}

/**
 * What the edit form sends: in an edit, only the columns that changed (the service keeps the
 * rest); in an add, only the filled columns, so the schema defaults apply to the others. The
 * service turns '' into NULL.
 */
export function editPayload(
  mode: 'add' | 'edit',
  columns: readonly string[],
  values: Readonly<Record<string, string>>,
  original: Readonly<Record<string, string>>,
): DataValues {
  const out: DataValues = {};
  for (const c of columns) {
    const v = values[c] ?? '';
    if (mode === 'add' ? v !== '' : v !== (original[c] ?? '')) out[c] = v;
  }
  return out;
}

// ---------------------------------------------------------------- columns and sort per table

/** Remembered per table in settings `ui.columns.data.<table>`. */
export interface ColumnPrefs {
  /** Column names in the owner's order; columns not listed follow in schema order. */
  order: string[];
  hidden: string[];
  sort: SortKey[];
}

export const EMPTY_PREFS: ColumnPrefs = { order: [], hidden: [], sort: [] };

export const columnPrefsKey = (table: string): string => `ui.columns.data.${table}`;

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Tolerates anything stored under the key (older shapes, hand edits in the Data area itself). */
export function normalizePrefs(raw: unknown): ColumnPrefs {
  if (!raw || typeof raw !== 'object') return EMPTY_PREFS;
  const o = raw as Record<string, unknown>;
  const sort = Array.isArray(o.sort)
    ? o.sort.flatMap((s): SortKey[] => {
        if (!s || typeof s !== 'object') return [];
        const { column, dir } = s as Record<string, unknown>;
        return typeof column === 'string' ? [{ column, dir: dir === 'desc' ? 'desc' : 'asc' }] : [];
      })
    : [];
  return { order: strings(o.order), hidden: strings(o.hidden), sort };
}

/** Every column of the table in the remembered order; new columns are appended in schema order. */
export function orderedColumns(all: readonly string[], prefs: ColumnPrefs): string[] {
  const known = prefs.order.filter((c, i) => all.includes(c) && prefs.order.indexOf(c) === i);
  return [...known, ...all.filter((c) => !known.includes(c))];
}

/** The columns the grid shows, in order. Never empty when the table has columns. */
export function visibleColumns(all: readonly string[], prefs: ColumnPrefs): string[] {
  const ordered = orderedColumns(all, prefs);
  const shown = ordered.filter((c) => !prefs.hidden.includes(c));
  return shown.length ? shown : ordered.slice(0, 1);
}

/** Moves a column one place earlier (-1) or later (+1) in the full order. */
export function moveColumn(all: readonly string[], prefs: ColumnPrefs, name: string, delta: -1 | 1): ColumnPrefs {
  const order = orderedColumns(all, prefs);
  const i = order.indexOf(name);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= order.length) return prefs;
  [order[i], order[j]] = [order[j]!, order[i]!];
  return { ...prefs, order };
}

export function setHidden(prefs: ColumnPrefs, name: string, hidden: boolean): ColumnPrefs {
  const rest = prefs.hidden.filter((c) => c !== name);
  return { ...prefs, hidden: hidden ? [...rest, name] : rest };
}

/** The remembered sort without columns the table no longer has. */
export function validSort(sort: readonly SortKey[], all: readonly string[]): SortKey[] {
  return sort.filter((s, i) => all.includes(s.column) && sort.findIndex((x) => x.column === s.column) === i);
}

/**
 * Click on a header. Plain click: sort by this column only (ascending, then descending, then
 * back to the default order). Shift+click (`multi`): add the column as the next key, or cycle
 * its direction in place, removing it after descending.
 */
export function toggleSort(sort: readonly SortKey[], column: string, multi: boolean): SortKey[] {
  const existing = sort.find((s) => s.column === column);
  if (!multi) {
    if (sort.length === 1 && existing) return existing.dir === 'asc' ? [{ column, dir: 'desc' }] : [];
    return [{ column, dir: 'asc' }];
  }
  if (!existing) return [...sort, { column, dir: 'asc' }];
  if (existing.dir === 'asc') return sort.map((s) => (s.column === column ? { column, dir: 'desc' } : s));
  return sort.filter((s) => s.column !== column);
}
