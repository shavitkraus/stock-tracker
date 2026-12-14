// The table every business screen uses (spec §7.3): click a header to sort (second click
// reverses), pages of `ui.pageSize` rows with the pager above the table, a totals row over all
// rows (not just the page), horizontal scroll with a sticky first column on phones (< 768 px).
// Sort is remembered per screen in settings.
//
// Compact tables: when the table's own container is narrower than 1100 px (half a laptop screen,
// a tablet) columns marked `compact: 'hide'` are hidden, headers wrap onto two lines, free text
// is clamped to two lines and row actions collapse into one icon plus a "more" menu. A Columns
// button lets the owner choose the columns, saved per table and per mode (compact / wide). The
// Excel export always has every column.
import * as Popover from '@radix-ui/react-popover';
import { ArrowDown, ArrowUp, ChevronsUpDown, Columns3, FileSpreadsheet, MoreHorizontal } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useSavedState, useUi } from '../app/uiStore';
import { downloadWorkbook, type ExportCell } from '../export/excel';
import {
  isDefaultChoice,
  lockedColumnId,
  setColumnVisible,
  splitRowActions,
  tableMode,
  visibleColumnIds,
  type SavedColumnChoices,
  type TableMode,
} from './columnVisibility';
import { Pager } from './Pager';
import { Button, cx, IconButton } from './ui';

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
  /** Extra classes for the header cell. */
  headerClassName?: string;
  /** Shown by default when the table is compact ('show', the default) or hidden ('hide'). Wide tables show every column. */
  compact?: 'show' | 'hide';
  /** Hidden by default while the table is narrower than this many px (a half-width window, a phone). */
  hideBelow?: number;
  /** Hidden by default in both modes (still offered in the column chooser and exported). */
  defaultHidden?: boolean;
  /**
   * Free text (name, notes, description …): wraps onto at most two lines with the full text in
   * the tooltip, instead of staying on one line like numbers, money and dates.
   */
  wrap?: boolean;
  /** Tooltip of a wrapped cell; defaults to the sort value when it is text. */
  title?: (row: T) => string | null | undefined;
  /**
   * Exported to Excel but never shown on screen, e.g. ticker and name that the screen merges into
   * one column (that column is then `noExport`). Keep it where the column was so the export
   * order does not change.
   */
  exportOnly?: boolean;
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

/**
 * A row action. Wide tables show each as an icon button; compact tables show the `primary` one
 * (else the first) and put the rest in a "more" menu with their labels, destructive ones last.
 */
export interface RowAction {
  id: string;
  label: string;
  /** Icon element, e.g. <Pencil className="size-4" />. */
  icon: ReactNode;
  onSelect: () => void;
  testId?: string;
  primary?: boolean;
  destructive?: boolean;
  disabled?: boolean;
}

export function defaultExportValue(v: SortValue): ExportCell {
  if (typeof v === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return { date: v };
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return { dateTime: v };
  }
  return v;
}

/** Plain-text header of a column for Excel and the column chooser. */
function headerText(c: { header: ReactNode; exportHeader?: string; id: string }): string {
  if (typeof c.header === 'string' || typeof c.header === 'number') return String(c.header);
  return c.exportHeader ?? c.id;
}

function exportHeaderText(c: { header: ReactNode; exportHeader?: string; id: string }): string {
  if (c.exportHeader) return c.exportHeader;
  return headerText(c);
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

/** Compact or wide, from the width of the element (measured, not the window). */
function useTableMode(): [RefObject<HTMLDivElement | null>, TableMode, number] {
  const ref = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<TableMode>('wide');
  // Rounded down, so dragging a window edge does not render the table for every pixel.
  const [width, setWidth] = useState(Infinity);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = (px: number) => {
      if (px <= 0) return;
      setMode(tableMode(px));
      setWidth(Math.floor(px / 20) * 20);
    };
    measure(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) measure(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, mode, width];
}

interface SavedTable {
  sort: SortState | null;
  columns?: SavedColumnChoices;
}

export interface DataTableProps<T> {
  /** Settings key suffix: sort and column choices are saved as `ui.columns.<screen>`. */
  screen: string;
  rows: readonly T[];
  columns: readonly Column<T>[];
  rowKey: (row: T) => string | number;
  defaultSort?: SortState | null;
  rowClassName?: (row: T) => string | undefined;
  rowTitle?: (row: T) => string | undefined;
  onRowDoubleClick?: (row: T) => void;
  /** Row actions as icons (wide) or an icon and a menu (compact). Use this, or `actions` for custom content. */
  rowActions?: (row: T) => RowAction[];
  /** Custom row action content, rendered as is in a last column. */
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
  /** Shows the Columns button (default: whenever the table has a toolbar, i.e. paging or export). */
  columnChooser?: boolean;
  testId?: string;
  /** Smaller type, tighter cells and the compact row actions in every mode, for tables with many columns. */
  dense?: boolean;
}

export function DataTable<T>({
  screen,
  rows,
  columns: allColumns,
  rowKey,
  defaultSort = null,
  rowClassName,
  rowTitle,
  onRowDoubleClick,
  rowActions,
  actions,
  caption,
  onSortedRows,
  paged = true,
  page: pageProp,
  onPageChange,
  totals,
  exportName,
  columnChooser,
  testId,
  dense = false,
}: DataTableProps<T>) {
  const { t, i18n } = useTranslation();
  const pageSize = useUi((s) => s.pageSize);
  const [saved, setSaved] = useSavedState<SavedTable>(`ui.columns.${screen}`, { sort: defaultSort });
  const sort = saved.sort === undefined ? defaultSort : saved.sort;
  const [rootRef, mode, width] = useTableMode();
  const columns = useMemo(
    () => allColumns.map((c) => (c.hideBelow !== undefined && width < c.hideBelow ? { ...c, defaultHidden: true } : c)),
    [allColumns, width],
  );
  const [innerPage, setInnerPage] = useState(0);
  const page = pageProp ?? innerPage;
  const setPage = (p: number) => {
    setInnerPage(p);
    onPageChange?.(p);
  };

  const overrides = saved.columns?.[mode];
  const shownIds = useMemo(() => visibleColumnIds(columns, mode, overrides), [columns, mode, overrides]);
  const shown = useMemo(() => columns.filter((c) => shownIds.has(c.id)), [columns, shownIds]);

  const sorted = useMemo(() => sortRows(rows, columns, sort), [rows, columns, sort]);
  useEffect(() => onSortedRows?.(sorted), [sorted, onSortedRows]);

  const pages = paged ? Math.max(1, Math.ceil(sorted.length / pageSize)) : 1;
  const current = Math.min(page, pages - 1);
  const visible = paged ? sorted.slice(current * pageSize, (current + 1) * pageSize) : sorted;
  const hasFooter = columns.some((c) => c.footer !== undefined);
  const hasActions = Boolean(actions || rowActions);
  const chooser = columnChooser ?? (paged || Boolean(exportName));

  function exportExcel() {
    if (!exportName) return;
    // Every column, shown or hidden, in the declared order.
    const cols = columns.filter((c) => !c.noExport);
    const rowsOut = sorted.map((row) => cols.map((c) => (c.exportValue ? c.exportValue(row) : defaultExportValue(c.sortValue?.(row)))));
    const totalRows: ExportCell[][] = [];
    if (hasFooter) totalRows.push(cols.map((c, i) => (c.exportFooter !== undefined ? c.exportFooter : i === 0 ? t('table.total') : null)));
    for (const tr of totals ?? []) totalRows.push(cols.map((c) => tr.exportCells?.[c.id] ?? null));
    downloadWorkbook(exportName, [
      {
        name: exportName,
        rtl: i18n.language === 'he',
        columns: cols.map((c) => ({ header: exportHeaderText(c), format: c.exportFormat })),
        rows: rowsOut,
        totals: totalRows,
      },
    ]);
  }

  function toggleSort(id: string) {
    setSaved((prev) => ({
      ...prev,
      sort: prev.sort?.id === id ? { id, desc: !prev.sort.desc } : { id, desc: false },
    }));
    setPage(0);
  }

  function setVisible(id: string, on: boolean) {
    setSaved((prev) => ({
      ...prev,
      sort: prev.sort === undefined ? defaultSort : prev.sort,
      columns: { ...prev.columns, [mode]: setColumnVisible(columns, mode, prev.columns?.[mode], id, on) },
    }));
  }

  function restoreDefault() {
    setSaved((prev) => {
      const next: SavedColumnChoices = { ...prev.columns };
      delete next[mode];
      return { ...prev, sort: prev.sort === undefined ? defaultSort : prev.sort, columns: next };
    });
  }

  const compact = mode === 'compact';
  // Tighter cells when compact, so more columns fit in a half-width window (owner, 2026-12-08).
  const cellPad = dense ? 'px-1.5' : compact ? 'px-2' : 'px-3';
  const align = (c: Column<T>) => (c.align === 'end' ? 'text-end' : c.align === 'center' ? 'text-center' : 'text-start');
  // Pinned on phones only; the background covers cells scrolled underneath.
  const sticky = 'max-md:sticky max-md:start-0 max-md:z-10 bg-inherit';
  const colSpan = shown.length + (hasActions ? 1 : 0);

  const cellContent = (c: Column<T>, row: T): ReactNode => {
    const content = c.cell(row);
    if (!c.wrap) return content;
    const sv = c.title ? c.title(row) : c.sortValue?.(row);
    const title = typeof sv === 'string' && sv ? sv : undefined;
    return (
      <div className="line-clamp-2 w-max max-w-56 whitespace-normal" title={title}>
        {content}
      </div>
    );
  };

  return (
    <div ref={rootRef} className="flex flex-col gap-2" data-testid={testId} data-mode={mode}>
      {caption}
      {(paged || exportName || chooser) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {paged ? <Pager page={current} pages={pages} count={sorted.length} onPage={setPage} /> : <span />}
          <div className="flex flex-wrap items-center gap-2">
            {chooser && (
              <ColumnChooser
                screen={screen}
                columns={columns}
                shownIds={shownIds}
                mode={mode}
                isDefault={isDefaultChoice(columns, mode, overrides)}
                onToggle={setVisible}
                onRestore={restoreDefault}
              />
            )}
            {exportName && (
              <Button size="sm" onClick={exportExcel} disabled={sorted.length === 0} data-testid={`export-${exportName}`}>
                <FileSpreadsheet className="size-4" />
                {t('table.export')}
              </Button>
            )}
          </div>
        </div>
      )}
      <div className="overflow-x-auto overscroll-x-contain rounded-lg border border-line bg-white">
        <table className={cx('w-full border-collapse tabular-nums', dense ? 'text-xs' : 'text-sm')}>
          <thead className="bg-mist text-slate-700">
            <tr>
              {shown.map((c, i) => {
                const active = sort?.id === c.id;
                // Headers wrap at spaces (never inside a word) onto at most two short lines.
                const label = <span className={cx(dense ? 'max-w-20' : 'max-w-28', '[overflow-wrap:normal] [word-break:keep-all]', align(c))}>{c.header}</span>;
                return (
                  <th
                    key={c.id}
                    scope="col"
                    className={cx(
                      'border-b border-line py-2 leading-tight font-medium whitespace-normal', cellPad,
                      align(c),
                      i === 0 && cx(sticky, 'bg-mist'),
                      c.headerClassName,
                    )}
                    aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}
                  >
                    {c.sortValue ? (
                      <button
                        type="button"
                        className="inline-flex min-h-11 items-center gap-1 rounded-sm hover:text-ink md:min-h-9"
                        onClick={() => toggleSort(c.id)}
                        title={t('table.sortHint')}
                      >
                        {label}
                        {active ? (
                          sort.desc ? <ArrowDown className="size-3.5 shrink-0" /> : <ArrowUp className="size-3.5 shrink-0" />
                        ) : (
                          <ChevronsUpDown className="size-3.5 shrink-0 opacity-40" />
                        )}
                      </button>
                    ) : (
                      <span className="inline-flex">{label}</span>
                    )}
                  </th>
                );
              })}
              {hasActions && <th className="border-b border-line px-2 py-2" />}
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr>
                <td colSpan={colSpan} className="px-3 py-6 text-center text-slate-500">
                  {t('table.empty')}
                </td>
              </tr>
            )}
            {visible.map((row) => (
              <tr
                key={rowKey(row)}
                className={cx('border-b border-line bg-white last:border-0 hover:bg-petrol-50', rowClassName?.(row))}
                title={rowTitle?.(row)}
                onDoubleClick={onRowDoubleClick ? () => onRowDoubleClick(row) : undefined}
              >
                {shown.map((c, i) => (
                  <td key={c.id} className={cx(cellPad, 'py-2', c.wrap ? 'whitespace-normal' : 'whitespace-nowrap', align(c), i === 0 && sticky, c.className)}>
                    {cellContent(c, row)}
                  </td>
                ))}
                {hasActions && (
                  <td className="px-1 py-1 whitespace-nowrap">
                    {rowActions ? <RowActions actions={rowActions(row)} compact={compact || dense} /> : actions?.(row)}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
          {((hasFooter && sorted.length > 0) || (totals?.length ?? 0) > 0) && (
            <tfoot className="bg-mist font-medium">
              {hasFooter && sorted.length > 0 && (
                <tr>
                  {shown.map((c, i) => (
                    <td key={c.id} className={cx('border-t border-slate-300 py-2 whitespace-nowrap', cellPad, align(c), i === 0 && cx(sticky, 'bg-mist'))}>
                      {c.footer ?? (i === 0 ? t('table.total') : null)}
                    </td>
                  ))}
                  {hasActions && <td className="border-t border-slate-300" />}
                </tr>
              )}
              {totals?.map((tr) => (
                <tr key={tr.key}>
                  {shown.map((c, i) => (
                    <td key={c.id} className={cx('border-t border-slate-300 py-2 whitespace-nowrap', cellPad, align(c), i === 0 && cx(sticky, 'bg-mist'))}>
                      {tr.cells[c.id] ?? null}
                    </td>
                  ))}
                  {hasActions && <td className="border-t border-slate-300" />}
                </tr>
              ))}
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

/** The Columns button: a checkbox per on-screen column, saved for the current mode. */
function ColumnChooser<T>({
  screen,
  columns,
  shownIds,
  mode,
  isDefault,
  onToggle,
  onRestore,
}: {
  screen: string;
  columns: readonly Column<T>[];
  shownIds: Set<string>;
  mode: TableMode;
  isDefault: boolean;
  onToggle: (id: string, on: boolean) => void;
  onRestore: () => void;
}) {
  const { t } = useTranslation();
  const locked = lockedColumnId(columns);
  const list = columns.filter((c) => !c.exportOnly);
  if (list.length < 2) return null;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button size="sm" data-testid={`columns-${screen}`}>
          <Columns3 className="size-4" />
          {t('table.columns')}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          sideOffset={6}
          align="end"
          collisionPadding={8}
          className="z-50 flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-64 max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-md border border-line bg-white shadow-float"
          data-testid={`columns-${screen}-menu`}
        >
          <div className="shrink-0 border-b border-line px-3 py-2">
            <p className="text-sm font-medium text-ink">{t('table.columnsTitle')}</p>
            <p className="text-xs text-slate-500">{mode === 'compact' ? t('table.columnsCompact') : t('table.columnsWide')}</p>
          </div>
          {/* The scroll box is a div: a fieldset does not shrink inside a flex column, so the list spilled under the footer. */}
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-1">
            <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend className="sr-only">{t('table.columnsTitle')}</legend>
            {list.map((c) => (
              <label key={c.id} className={cx('flex min-h-11 items-center gap-2 text-sm md:min-h-8', c.id === locked ? 'text-slate-500' : 'cursor-pointer')}>
                <input
                  type="checkbox"
                  className="size-4 accent-petrol"
                  checked={shownIds.has(c.id)}
                  disabled={c.id === locked}
                  onChange={(e) => onToggle(c.id, e.target.checked)}
                  data-testid={`columns-${screen}-${c.id}`}
                />
                {headerText(c)}
              </label>
            ))}
            </fieldset>
          </div>
          <div className="flex shrink-0 flex-col gap-1 border-t border-line px-3 py-2">
            <p className="text-xs text-slate-500">{t('table.columnsHint')}</p>
            <button
              type="button"
              className="min-h-11 self-start text-sm text-petrol-700 underline-offset-2 hover:underline disabled:text-slate-400 disabled:no-underline md:min-h-8"
              onClick={onRestore}
              disabled={isDefault}
              data-testid={`columns-${screen}-restore`}
            >
              {t('table.columnsRestore')}
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Row action icons; compact: the main one plus a "more" menu. */
function RowActions({ actions, compact }: { actions: RowAction[]; compact: boolean }) {
  const { inline, menu } = splitRowActions(actions, compact ? 'compact' : 'wide');
  return (
    <div className="flex items-center gap-0.5">
      {inline.map((a) => (
        <IconButton
          key={a.id}
          label={a.label}
          onClick={a.onSelect}
          disabled={a.disabled}
          className={a.destructive ? 'text-loss' : undefined}
          data-testid={a.testId}
        >
          {a.icon}
        </IconButton>
      ))}
      {menu.length > 0 && <ActionMenu actions={menu} />}
    </div>
  );
}

function ActionMenu({ actions }: { actions: RowAction[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const items = Array.from(contentRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);
    if (items.length === 0) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : e.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconButton label={t('table.moreActions')} aria-haspopup="menu" aria-expanded={open}>
          <MoreHorizontal className="size-4" />
        </IconButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          ref={contentRef}
          role="menu"
          aria-label={t('table.moreActions')}
          sideOffset={4}
          align="end"
          collisionPadding={8}
          onKeyDown={onKeyDown}
          className="z-50 min-w-44 rounded-md border border-line bg-white p-1 shadow-float"
        >
          {actions.map((a) => (
            <button
              key={a.id}
              type="button"
              role="menuitem"
              disabled={a.disabled}
              className={cx(
                'flex min-h-11 w-full items-center gap-2 rounded-md px-3 text-start text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-petrol disabled:cursor-not-allowed disabled:text-slate-400 md:min-h-9',
                a.destructive ? 'text-loss hover:bg-loss-soft' : 'text-ink hover:bg-petrol-50',
              )}
              onClick={() => {
                setOpen(false);
                a.onSelect();
              }}
              data-testid={a.testId}
            >
              <span className="inline-flex shrink-0" aria-hidden="true">
                {a.icon}
              </span>
              {a.label}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
