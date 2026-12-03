// The table every business screen uses (spec §7.3): click a header to sort (second click
// reverses), pages of `ui.pageSize` rows with the pager above the table, a totals row over all
// rows (not just the page), horizontal scroll with a sticky first column on narrow screens.
// Sort is remembered per screen in settings.
import { ArrowDown, ArrowUp, ChevronsUpDown, FileSpreadsheet } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSavedState, useUi } from '../app/uiStore';
import { downloadWorkbook, type ExportCell } from '../export/excel';
import { Pager } from './Pager';
import { Button, cx } from './ui';

export type SortValue = string | number | null | undefined;

export interface Column<T> {
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  /** Value used to sort; text sorts alphabetically, numbers numerically, ISO dates chronologically. Omit for unsortable. */
  sortValue?: (row: T) => SortValue;
  /** Totals row content (computed by the caller over all filtered rows). */
  footer?: ReactNode;
  align?: 'start' | 'end' | 'center';
  className?: string;
  /** Excel header; defaults to `header` when it is plain text. */
  exportHeader?: string;
  /**
   * Excel cell value. Defaults to `sortValue`, where a 'YYYY-MM-DD' string becomes a date cell and an
   * ISO timestamp a date-time cell. Give it whenever the sort key is not the value itself.
   */
  exportValue?: (row: T) => ExportCell;
  /** Excel number format, e.g. '#,##0.00'. */
  exportFormat?: string;
  /** Totals row value in Excel (the on-screen footer is React content). */
  exportFooter?: ExportCell;
  /** Leave this column out of the export (e.g. colour chips, inputs). */
  noExport?: boolean;
}

/** Extra totals rows (e.g. one in ILS and one in USD): cells by column id. */
export interface TotalsRow {
  key: string;
  cells: Partial<Record<string, ReactNode>>;
  exportCells?: Partial<Record<string, ExportCell>>;
}

export function defaultExportValue(v: SortValue): ExportCell {
  if (typeof v === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return { date: v };
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return { dateTime: v };
  }
  return v;
}

/** Plain-text header of a column for Excel. */
function headerText(c: { header: ReactNode; exportHeader?: string; id: string }): string {
  if (c.exportHeader) return c.exportHeader;
  return typeof c.header === 'string' || typeof c.header === 'number' ? String(c.header) : c.id;
}

export interface SortState {
  id: string;
  desc: boolean;
}

const collator = new Intl.Collator(['he', 'en'], { numeric: true, sensitivity: 'base' });

function compare(a: SortValue, b: SortValue): number {
  const an = a === null || a === undefined || a === '';
  const bn = b === null || b === undefined || b === '';
  if (an || bn) return an === bn ? 0 : an ? 1 : -1; // empty values last
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return collator.compare(String(a), String(b));
}

export function sortRows<T>(rows: readonly T[], columns: readonly Column<T>[], sort: SortState | null): T[] {
  const col = sort && columns.find((c) => c.id === sort.id);
  if (!col?.sortValue) return [...rows];
  const get = col.sortValue;
  const dir = sort!.desc ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index, key: get(row) }))
    .sort((x, y) => {
      const c = compare(x.key, y.key);
      // empty values stay last in both directions; ties keep the incoming order
      if (c !== 0) {
        const xEmpty = x.key === null || x.key === undefined || x.key === '';
        const yEmpty = y.key === null || y.key === undefined || y.key === '';
        return xEmpty || yEmpty ? c : c * dir;
      }
      return x.index - y.index;
    })
    .map((x) => x.row);
}

export interface DataTableProps<T> {
  /** Settings key suffix: sort is saved as `ui.columns.<screen>`. */
  screen: string;
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T) => string | number;
  defaultSort?: SortState | null;
  rowClassName?: (row: T) => string | undefined;
  rowTitle?: (row: T) => string | undefined;
  onRowDoubleClick?: (row: T) => void;
  /** Row actions, rendered in a last column. */
  actions?: (row: T) => ReactNode;
  /** Above the pager, e.g. a summary. */
  caption?: ReactNode;
  /** Exposes the sorted rows (all pages), e.g. for serial entry or export. */
  onSortedRows?: (rows: T[]) => void;
  /** Disable paging (small tables). */
  paged?: boolean;
  /** Optional controlled page (0-based), e.g. to move to the page of a row being focused. */
  page?: number;
  onPageChange?: (page: number) => void;
  /** Totals rows shown under the table (in addition to column footers) and exported. */
  totals?: TotalsRow[];
  /** Shows an Excel button; the file is `<exportName>_<date_time>.xlsx` with all filtered rows in the on-screen order. */
  exportName?: string;
  testId?: string;
}

export function DataTable<T>({
  screen,
  rows,
  columns,
  rowKey,
  defaultSort = null,
  rowClassName,
  rowTitle,
  onRowDoubleClick,
  actions,
  caption,
  onSortedRows,
  paged = true,
  page: pageProp,
  onPageChange,
  totals,
  exportName,
  testId,
}: DataTableProps<T>) {
  const { t, i18n } = useTranslation();
  const pageSize = useUi((s) => s.pageSize);
  const [saved, setSaved] = useSavedState<{ sort: SortState | null }>(`ui.columns.${screen}`, { sort: defaultSort });
  const sort = saved.sort;
  const [innerPage, setInnerPage] = useState(0);
  const page = pageProp ?? innerPage;
  const setPage = (p: number) => {
    setInnerPage(p);
    onPageChange?.(p);
  };

  const sorted = useMemo(() => sortRows(rows, columns, sort), [rows, columns, sort]);
  useEffect(() => onSortedRows?.(sorted), [sorted, onSortedRows]);

  const pages = paged ? Math.max(1, Math.ceil(sorted.length / pageSize)) : 1;
  const current = Math.min(page, pages - 1);
  const visible = paged ? sorted.slice(current * pageSize, (current + 1) * pageSize) : sorted;
  const hasFooter = columns.some((c) => c.footer !== undefined);

  function exportExcel() {
    if (!exportName) return;
    const cols = columns.filter((c) => !c.noExport);
    const rowsOut = sorted.map((row) => cols.map((c) => (c.exportValue ? c.exportValue(row) : defaultExportValue(c.sortValue?.(row)))));
    const totalRows: ExportCell[][] = [];
    if (hasFooter) totalRows.push(cols.map((c, i) => (c.exportFooter !== undefined ? c.exportFooter : i === 0 ? t('table.total') : null)));
    for (const tr of totals ?? []) totalRows.push(cols.map((c) => tr.exportCells?.[c.id] ?? null));
    downloadWorkbook(exportName, [
      {
        name: exportName,
        rtl: i18n.language === 'he',
        columns: cols.map((c) => ({ header: headerText(c), format: c.exportFormat })),
        rows: rowsOut,
        totals: totalRows,
      },
    ]);
  }

  function toggleSort(id: string) {
    setSaved((prev) => ({
      sort: prev.sort?.id === id ? { id, desc: !prev.sort.desc } : { id, desc: false },
    }));
    setPage(0);
  }

  const align = (c: Column<T>) => (c.align === 'end' ? 'text-end' : c.align === 'center' ? 'text-center' : 'text-start');
  const sticky = 'sticky start-0 z-10 bg-inherit';

  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      {caption}
      {(paged || exportName) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {paged ? <Pager page={current} pages={pages} count={sorted.length} onPage={setPage} /> : <span />}
          {exportName && (
            <Button size="sm" onClick={exportExcel} disabled={sorted.length === 0} data-testid={`export-${exportName}`}>
              <FileSpreadsheet className="size-4" />
              {t('table.export')}
            </Button>
          )}
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="w-full border-collapse text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              {columns.map((c, i) => {
                const active = sort?.id === c.id;
                return (
                  <th
                    key={c.id}
                    scope="col"
                    className={cx('border-b border-slate-200 px-3 py-2 font-medium whitespace-nowrap', align(c), i === 0 && cx(sticky, 'bg-slate-50'))}
                    aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
                  >
                    {c.sortValue ? (
                      <button
                        type="button"
                        className="inline-flex min-h-9 items-center gap-1 hover:text-slate-900"
                        onClick={() => toggleSort(c.id)}
                        title={t('table.sortHint')}
                      >
                        {c.header}
                        {active ? (
                          sort.desc ? <ArrowDown className="size-3.5" /> : <ArrowUp className="size-3.5" />
                        ) : (
                          <ChevronsUpDown className="size-3.5 opacity-40" />
                        )}
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                );
              })}
              {actions && <th className="border-b border-slate-200 px-2 py-2" />}
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr>
                <td colSpan={columns.length + (actions ? 1 : 0)} className="px-3 py-6 text-center text-slate-500">
                  {t('table.empty')}
                </td>
              </tr>
            )}
            {visible.map((row) => (
              <tr
                key={rowKey(row)}
                className={cx('border-b border-slate-100 bg-white last:border-0 hover:bg-slate-50', rowClassName?.(row))}
                title={rowTitle?.(row)}
                onDoubleClick={onRowDoubleClick ? () => onRowDoubleClick(row) : undefined}
              >
                {columns.map((c, i) => (
                  <td key={c.id} className={cx('px-3 py-2 whitespace-nowrap', align(c), i === 0 && sticky, c.className)}>
                    {c.cell(row)}
                  </td>
                ))}
                {actions && <td className="px-1 py-1 whitespace-nowrap">{actions(row)}</td>}
              </tr>
            ))}
          </tbody>
          {((hasFooter && sorted.length > 0) || (totals?.length ?? 0) > 0) && (
            <tfoot className="bg-slate-50 font-medium">
              {hasFooter && sorted.length > 0 && (
              <tr>
                {columns.map((c, i) => (
                  <td key={c.id} className={cx('border-t border-slate-300 px-3 py-2 whitespace-nowrap', align(c), i === 0 && cx(sticky, 'bg-slate-50'))}>
                    {c.footer ?? (i === 0 ? t('table.total') : null)}
                  </td>
                ))}
                {actions && <td className="border-t border-slate-300" />}
              </tr>
              )}
              {totals?.map((tr) => (
                <tr key={tr.key}>
                  {columns.map((c, i) => (
                    <td key={c.id} className={cx('border-t border-slate-300 px-3 py-2 whitespace-nowrap', align(c), i === 0 && cx(sticky, 'bg-slate-50'))}>
                      {tr.cells[c.id] ?? null}
                    </td>
                  ))}
                  {actions && <td className="border-t border-slate-300" />}
                </tr>
              ))}
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
