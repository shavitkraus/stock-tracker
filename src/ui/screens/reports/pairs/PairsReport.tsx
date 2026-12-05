// (b) Buy–Sell Pairs Report (spec §9.10 b, §8.7). Each buy lot is a bordered block with the
// sells FIFO matched to it indented beneath and its open remainder marked "open"; blocks are
// shaded alternately; a subtotal follows each account+security and grand totals come last (per
// currency, and in ILS and USD at the current rate). Columns are reordered by drag and drop or
// keyboard (persisted); the Excel export keeps the grouping and the on-screen column order.
// Securities only: options keep their P/L on the options screen (SPEC_ADDENDUM D.5).
//
// The shared DataTable cannot draw nested blocks, so this renders its own accessible table.
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from '@dnd-kit/core';
import { horizontalListSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { ChevronDown, CornerDownLeft, CornerDownRight, FileSpreadsheet, GripVertical, X } from 'lucide-react';
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Decimal } from '../../../../domain/money';
import type { AppData } from '../../../../services/appData';
import { useAppData } from '../../../app/env';
import { useSavedState, useUi } from '../../../app/uiStore';
import { AccountChip, Money, Pct, PriceDisplay, Quantity, securityLabel } from '../../../components/display';
import { DateRangeFilter, defaultDateRange, SearchBox } from '../../../components/filters';
import { Pager } from '../../../components/Pager';
import { SecurityPicker } from '../../../components/SecurityPicker';
import { Alert, Button, Checkbox, cx, Ltr, Select } from '../../../components/ui';
import { downloadWorkbook } from '../../../export/excel';
import { RateDisplay } from '../../../components/RateDisplay';
import { formatDate, formatRate } from '../../../format';
import { pairsExportSheet } from './pairsExport';
import {
  defaultPairsFilters,
  moveColumn,
  normaliseColumnOrder,
  PAIRS_COLUMNS,
  pairsLines,
  pairsReport,
  pairsScope,
  type GroupOrder,
  type PairsColumnId,
  type PairsFilters,
  type PairsLine,
} from './pairsRows';

const NUMERIC: ReadonlySet<PairsColumnId> = new Set(['quantity', 'price', 'cost', 'openCost', 'proceeds', 'profitLoss', 'profitLossPct', 'buyFees', 'sellFees', 'netProfitLoss', 'unrealised']);

const positive = (v: Decimal | null) => v !== null && v.gt(0);

/** P/L: green when positive; Money already paints negatives red with a minus. */
function PlMoney({ value, currency }: { value: Decimal | null; currency: PairsLine['currency'] }) {
  return <Money value={value} currency={currency} className={positive(value) ? 'text-emerald-700' : undefined} />;
}

function PlPct({ value }: { value: Decimal | null }) {
  return <span className={positive(value) ? 'text-emerald-700' : undefined}>{<Pct value={value} />}</span>;
}

export function PairsReport() {
  const { t, i18n } = useTranslation('reportPairs');
  const data = useAppData();
  const globalAccount = useUi((s) => s.accountFilter);
  const pageSize = useUi((s) => s.pageSize);
  const rtl = i18n.language === 'he';

  // Only what the owner changed is stored; the first visit uses the default date range (§7.3).
  const [initialRange] = useState(defaultDateRange);
  const [saved, setSaved] = useSavedState<Partial<PairsFilters>>('ui.filters.reportPairs', {});
  const filters = useMemo<PairsFilters>(() => ({ ...defaultPairsFilters(initialRange), ...saved }), [saved, initialRange]);
  const patch = (p: Partial<PairsFilters>) => {
    setSaved((prev) => ({ ...prev, ...p }));
    setPage(0);
  };
  const [savedColumns, setColumns] = useSavedState<{ order?: unknown }>('ui.columns.reportPairs', {});
  const order = useMemo(() => normaliseColumnOrder(savedColumns.order), [savedColumns]);
  const [page, setPage] = useState(0);

  const report = useMemo(() => {
    if (!data) return null;
    return pairsReport({
      transactions: data.transactions,
      securities: data.securityMap,
      accounts: data.accountMap,
      scope: pairsScope(data.accounts, filters.accounts, globalAccount),
      filters,
      rate: data.rate?.rate ?? null,
    });
  }, [data, filters, globalAccount]);

  const headers = useMemo(() => Object.fromEntries(PAIRS_COLUMNS.map((c) => [c, t(`col.${c}`)])) as Record<PairsColumnId, string>, [t]);

  if (!data || !report) return <p>{t('common:common.loading')}</p>;

  const pages = Math.max(1, Math.ceil(report.groups.length / pageSize));
  const current = Math.min(page, pages - 1);
  const bodyLines = pairsLines({ ...report, groups: report.groups.slice(current * pageSize, (current + 1) * pageSize), byCurrency: [], converted: [] });
  const totalLines = pairsLines({ ...report, groups: [] });
  const hasUnmatched = report.groups.some((g) => g.unmatched.length > 0);
  const currencyName = (c: string) => t(`common:currency.${c}`);
  const kindText = (l: PairsLine): string => {
    if (l.kind === 'total' || l.kind === 'converted') return t(`kind.${l.kind}`, { currency: currencyName(l.currency ?? '') });
    if (l.kind === 'securityTotal') return t('kind.securityTotal', { ticker: data.securityMap.get(l.securityId ?? -1)?.ticker ?? '' });
    return t(`kind.${l.kind}`);
  };
  // Spec §5.1: a screen that converts shows the rate used and its date.
  const rateNote =
    data.rate && report.converted.length > 0
      ? `${t('common:rate.label')}: ${t('common:rate.value', { rate: formatRate(data.rate.rate) })} (${formatDate(data.rate.date)}${data.rate.isManual ? `, ${t('common:rate.manual')}` : ''})`
      : undefined;

  function exportExcel() {
    if (!data || !report) return;
    downloadWorkbook('buy-sell-pairs', [
      pairsExportSheet({
        name: t('reports:tab.pairs'),
        rtl,
        lines: pairsLines(report),
        order,
        headers,
        kindLabel: (l) => (l.kind === 'buy' && l.isOpening ? `${kindText(l)} (${t('opening')})` : kindText(l)),
        accountName: (id) => data.accountMap.get(id)?.name ?? '',
        securityLabel: (id) => {
          const s = data.securityMap.get(id);
          return s ? securityLabel(s) : '';
        },
        currencyLabel: (l) => currencyName(l.currency ?? ''),
        unitOf: (id) => data.securityMap.get(id)?.currency ?? 'USD',
        rateNote,
      }),
    ]);
  }

  // One <tbody> per account+security group, headed by a rowgroup header that labels its rows.
  // A security's combined subtotal (security-first order) gets a <tbody> of its own.
  const sections: { key: string; header: PairsLine | null; lines: PairsLine[] }[] = [];
  for (const l of bodyLines) {
    const last = sections[sections.length - 1];
    if (l.kind === 'securityTotal') sections.push({ key: `s${l.securityId}`, header: null, lines: [l] });
    else if (last?.header && last.header.groupKey === l.groupKey) last.lines.push(l);
    else sections.push({ key: `g${l.groupKey}`, header: l, lines: [l] });
  }

  const tr = (key: string, opts?: Record<string, unknown>): string => t(key, opts ?? {});
  const cellFor = (l: PairsLine, col: PairsColumnId): ReactNode => renderCell(l, col, { data, t: tr, rtl, kindText });
  // The first column (in the owner's order) stays visible when the table scrolls sideways; it
  // takes its row's background so nothing shows through.
  const stickyCell = 'sticky start-0 z-[1] bg-inherit';
  const align = (col: PairsColumnId) => (NUMERIC.has(col) ? 'text-end' : 'text-start');

  function lineRow(l: PairsLine, next: PairsLine | undefined, key: number) {
    const inBlock = l.kind === 'buy' || l.nested === true;
    const lastInBlock = inBlock && !(next?.nested && next.blockIndex === l.blockIndex);
    const rowClass =
      inBlock
        ? cx((l.blockIndex ?? 0) % 2 === 0 ? 'bg-white' : 'bg-sky-50', l.kind === 'buy' ? 'font-medium text-slate-900' : 'text-slate-700')
        : l.kind === 'unmatched'
          ? 'bg-amber-50'
          : l.kind === 'securityTotal'
            ? 'bg-slate-200 font-semibold'
            : 'bg-slate-100 font-semibold';
    return (
      <tr key={key} className={rowClass} data-testid={`pairs-line-${l.kind}`}>
        {order.map((col, ci) => (
          <td
            key={col}
            className={cx(
              'px-3 whitespace-nowrap',
              align(col),
              ci === 0 && stickyCell,
              inBlock
                ? cx(
                    // The block's frame: top on the buy line, bottom on its last line, sides on the outer cells.
                    'border-slate-400 py-1.5',
                    l.kind === 'buy' && 'border-t-2 pt-2',
                    lastInBlock && 'border-b-2 pb-2',
                    ci === 0 && 'border-s-2',
                    ci === order.length - 1 && 'border-e-2',
                  )
                : cx('py-2', (l.kind === 'subtotal' || l.kind === 'securityTotal') && 'border-t border-b-2 border-slate-300'),
            )}
          >
            {cellFor(l, col)}
          </td>
        ))}
      </tr>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <PairsFiltersBar data={data} filters={filters} patch={patch} reset={() => setSaved({})} />

      {hasUnmatched && <Alert kind="warning">{t('unmatchedNote')}</Alert>}
      {!data.rate && report.byCurrency.length > 0 && <Alert kind="info">{t('rateMissing')}</Alert>}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Pager page={current} pages={pages} count={report.groups.length} onPage={setPage} />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" onClick={() => setColumns({})} data-testid="pairs-reset-columns">
            {t('resetColumns')}
          </Button>
          <Button size="sm" onClick={exportExcel} disabled={report.groups.length === 0} data-testid="export-buy-sell-pairs">
            <FileSpreadsheet className="size-4" />
            {t('common:table.export')}
          </Button>
        </div>
      </div>

      <ColumnDnd order={order} headers={headers} onMove={(next) => setColumns({ order: next })}>
        <div className="max-w-full overflow-x-auto rounded-lg border border-slate-200 bg-white" data-testid="pairs-table">
          <table className="w-full border-separate border-spacing-0 text-sm">
            <caption className="sr-only">{t('caption')}</caption>
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <SortableContext items={order} strategy={horizontalListSortingStrategy}>
                  {order.map((id, i) => (
                    <SortableHeader
                      key={id}
                      id={id}
                      label={headers[id]}
                      handleLabel={t('dnd.handle', { column: headers[id] })}
                      numeric={NUMERIC.has(id)}
                      sticky={i === 0}
                    />
                  ))}
                </SortableContext>
              </tr>
            </thead>
            {sections.length === 0 && (
              <tbody>
                <tr>
                  <td colSpan={order.length} className="px-3 py-6 text-center text-slate-500">
                    {t('empty')}
                  </td>
                </tr>
              </tbody>
            )}
            {sections.map((s) => {
              const h = s.header;
              const sec = h ? data.securityMap.get(h.securityId!) : undefined;
              return (
                <tbody key={s.key} data-testid={h ? 'pairs-group' : 'pairs-security-total'}>
                  {h && (
                    <tr className="bg-slate-100">
                      <th scope="rowgroup" colSpan={order.length} className="border-t-2 border-slate-400 px-3 pt-4 pb-2 text-start font-semibold text-slate-800">
                        <span className="sticky start-3 inline-flex flex-wrap items-center gap-2">
                          <AccountChip account={data.accountMap.get(h.accountId!)} />
                          <span className="text-slate-400" aria-hidden>
                            ·
                          </span>
                          {sec && (
                            <span>
                              <Ltr className="font-semibold">{sec.ticker}</Ltr> <span className="font-normal text-slate-600">{sec.name}</span>
                            </span>
                          )}
                        </span>
                      </th>
                    </tr>
                  )}
                  {s.lines.map((l, i) => lineRow(l, s.lines[i + 1], i))}
                </tbody>
              );
            })}
            {totalLines.length > 0 && (
              <tfoot className="font-semibold">
                {totalLines.map((l, i) => (
                  <tr key={i} className="bg-slate-50" data-testid={`pairs-line-${l.kind}`}>
                    {order.map((col, ci) => (
                      <td
                        key={col}
                        className={cx(
                          'px-3 py-2 whitespace-nowrap',
                          align(col),
                          ci === 0 && stickyCell,
                          i === 0 ? 'border-t-4 border-double border-slate-400' : 'border-t border-slate-200',
                        )}
                      >
                        {cellFor(l, col)}
                      </td>
                    ))}
                  </tr>
                ))}
                {report.converted.length > 0 && (
                  <tr className="bg-slate-50 font-normal" data-testid="pairs-rate">
                    <td colSpan={order.length} className="border-t border-slate-200 px-3 py-1">
                      <span className="sticky start-3">
                        <RateDisplay />
                      </span>
                    </td>
                  </tr>
                )}
              </tfoot>
            )}
          </table>
        </div>
      </ColumnDnd>
    </div>
  );
}

function renderCell(
  l: PairsLine,
  col: PairsColumnId,
  ctx: { data: AppData; t: (key: string, opts?: Record<string, unknown>) => string; rtl: boolean; kindText: (l: PairsLine) => string },
): ReactNode {
  const { data, t, rtl } = ctx;
  const sec = l.securityId === null ? undefined : data.securityMap.get(l.securityId);
  switch (col) {
    case 'kind': {
      if (l.kind === 'sell' || l.kind === 'open' || l.kind === 'unmatched') {
        const Arrow = rtl ? CornerDownLeft : CornerDownRight;
        return (
          <span className="inline-flex items-center gap-1 ps-4">
            <Arrow className="size-3.5 text-slate-400" aria-hidden />
            {l.kind === 'open' ? (
              <span className="rounded bg-amber-200 px-1.5 text-xs font-semibold text-amber-900" title={t('openTitle')}>
                {ctx.kindText(l)}
                <span className="sr-only">: {t('openTitle')}</span>
              </span>
            ) : l.kind === 'unmatched' ? (
              <span className="font-medium text-amber-800" title={t('unmatchedTitle')}>
                {ctx.kindText(l)}
                <span className="sr-only">: {t('unmatchedTitle')}</span>
              </span>
            ) : (
              ctx.kindText(l)
            )}
          </span>
        );
      }
      return (
        <span className="inline-flex items-center gap-1.5">
          {ctx.kindText(l)}
          {l.kind === 'buy' && l.isOpening && <span className="rounded bg-slate-200 px-1.5 text-xs font-normal text-slate-700">{t('opening')}</span>}
        </span>
      );
    }
    case 'account':
      return l.accountId === null || l.kind === 'subtotal' ? null : <AccountChip account={data.accountMap.get(l.accountId)} />;
    case 'security':
      return sec && l.kind !== 'subtotal' && l.kind !== 'securityTotal' ? (
        <span title={sec.name}>
          <Ltr className="font-medium">{sec.ticker}</Ltr>
        </span>
      ) : sec ? (
        <Ltr>{sec.ticker}</Ltr>
      ) : null;
    case 'date':
      return l.date ? <Ltr className="tabular-nums">{formatDate(l.date)}</Ltr> : null;
    case 'quantity':
      return l.quantity === null ? null : <Quantity value={l.quantity} />;
    case 'price':
      return l.price === null || !sec ? null : <PriceDisplay price={l.price} unit={sec.currency} />;
    case 'currency':
      return l.currency ? t(`common:currency.${l.currency}`) : null;
    case 'profitLoss':
    case 'netProfitLoss':
    case 'unrealised':
      return <PlMoney value={l[col]} currency={l.currency} />;
    case 'profitLossPct':
      return <PlPct value={l.profitLossPct} />;
    default:
      return <Money value={l[col]} currency={l.currency} />;
  }
}

/** Drag-and-drop (pointer, touch and keyboard) column reordering. */
function ColumnDnd({
  order,
  headers,
  onMove,
  children,
}: {
  order: PairsColumnId[];
  headers: Record<PairsColumnId, string>;
  onMove: (next: PairsColumnId[]) => void;
  children: ReactNode;
}) {
  const { t } = useTranslation('reportPairs');
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const name = (id: string | number) => headers[id as PairsColumnId] ?? String(id);
  const announcements: Announcements = {
    onDragStart: ({ active }) => t('dnd.start', { column: name(active.id) }),
    onDragOver: ({ active, over }) => (over ? t('dnd.over', { column: name(active.id), over: name(over.id) }) : undefined),
    onDragEnd: ({ active, over }) =>
      over ? t('dnd.end', { column: name(active.id), over: name(over.id) }) : t('dnd.endNone', { column: name(active.id) }),
    onDragCancel: ({ active }) => t('dnd.cancel', { column: name(active.id) }),
  };
  function onDragEnd({ active, over }: DragEndEvent) {
    if (over && active.id !== over.id) onMove(moveColumn(order, active.id as PairsColumnId, over.id as PairsColumnId));
  }
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={onDragEnd}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t('dnd.instructions') } }}
    >
      {children}
    </DndContext>
  );
}

function SortableHeader({
  id,
  label,
  handleLabel,
  numeric,
  sticky,
}: {
  id: PairsColumnId;
  label: string;
  handleLabel: string;
  numeric: boolean;
  sticky: boolean;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style: CSSProperties = {
    // Columns move sideways only.
    transform: transform ? `translate3d(${transform.x}px, 0, 0)` : undefined,
    transition,
  };
  return (
    <th
      ref={setNodeRef}
      scope="col"
      style={style}
      className={cx(
        'border-b border-slate-200 bg-slate-50 px-2 py-1 font-medium whitespace-nowrap',
        numeric ? 'text-end' : 'text-start',
        // The first column stays put on the inline-start side while the table scrolls.
        sticky && 'sticky start-0 z-[2]',
        isDragging && cx(!sticky && 'relative', 'z-10 opacity-80 shadow-md'),
      )}
      data-testid={`pairs-col-${id}`}
    >
      <span className={cx('inline-flex items-center gap-0.5', numeric && 'flex-row-reverse')}>
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={handleLabel}
          title={handleLabel}
          className="inline-flex min-h-9 min-w-7 cursor-grab touch-none items-center justify-center rounded text-slate-400 hover:bg-slate-200 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-blue-500 active:cursor-grabbing"
        >
          <GripVertical className="size-4" aria-hidden />
        </button>
        {label}
      </span>
    </th>
  );
}

function PairsFiltersBar({
  data,
  filters,
  patch,
  reset,
}: {
  data: AppData;
  filters: PairsFilters;
  patch: (p: Partial<PairsFilters>) => void;
  reset: () => void;
}) {
  const { t } = useTranslation('reportPairs');
  const globalAccount = useUi((s) => s.accountFilter);
  const picked = filters.accounts.filter((id) => data.accountMap.has(id));
  const ordered = [...data.accounts.filter((a) => a.isActive), ...data.accounts.filter((a) => !a.isActive)];
  const globalLabel = globalAccount === 'ALL' ? t('common:filter.allAccounts') : (data.accountMap.get(globalAccount)?.name ?? t('common:filter.allAccounts'));
  const accountSummary =
    picked.length === 0
      ? t('accountsFollowGlobal', { label: globalLabel })
      : t('accountsPicked', { count: picked.length, names: picked.map((id) => data.accountMap.get(id)?.name).join(', ') });

  // Only securities that were ever bought or sold can appear in the report.
  const traded = useMemo(() => {
    const ids = new Set<number>();
    for (const tx of data.transactions) if ((tx.type === 'BUY' || tx.type === 'SELL') && tx.securityId !== null) ids.add(tx.securityId);
    return data.securities.filter((s) => ids.has(s.id));
  }, [data]);
  const pickedSecurities = filters.securityIds.map((id) => data.securityMap.get(id)).filter((s) => s !== undefined);

  const toggleAccount = (id: number, on: boolean) => patch({ accounts: on ? [...picked, id] : picked.filter((x) => x !== id) });

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-slate-200 bg-white p-3" role="group" aria-label={t('filters')} data-testid="pairs-filters">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex w-full flex-col text-xs text-slate-600 sm:w-auto">
          <span id="pairs-accounts-label">{t('accounts')}</span>
          <details className="relative" data-testid="pairs-accounts">
            <summary
              className="flex min-h-11 w-full cursor-pointer list-none items-center justify-between gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-900 sm:w-64"
              aria-describedby="pairs-accounts-label"
            >
              <span className="truncate">{accountSummary}</span>
              <ChevronDown className="size-4 shrink-0 text-slate-400" aria-hidden />
            </summary>
            <fieldset className="absolute start-0 z-20 mt-1 flex w-72 max-w-[calc(100vw-2rem)] flex-col rounded-md border border-slate-200 bg-white p-2 shadow-lg">
              <legend className="sr-only">{t('accounts')}</legend>
              <p className="px-1 pb-1 text-xs text-slate-500">{t('accountsHelp')}</p>
              {ordered.map((a) => (
                <Checkbox
                  key={a.id}
                  label={<AccountChip account={a} />}
                  checked={picked.includes(a.id)}
                  onChange={(e) => toggleAccount(a.id, e.target.checked)}
                  data-testid={`pairs-account-${a.id}`}
                />
              ))}
              <Button size="sm" variant="ghost" onClick={() => patch({ accounts: [] })} disabled={picked.length === 0}>
                {t('accountsClear')}
              </Button>
            </fieldset>
          </details>
        </div>

        <div className="flex w-full flex-col text-xs text-slate-600 sm:w-64">
          <span>{t('securities')}</span>
          <SecurityPicker
            securities={traded.filter((s) => !filters.securityIds.includes(s.id))}
            value={null}
            onChange={(id) => id !== null && patch({ securityIds: [...filters.securityIds, id] })}
            placeholder={pickedSecurities.length === 0 ? t('securitiesAll') : t('addSecurity')}
          />
        </div>

        <div className="flex w-full flex-col text-xs text-slate-600 sm:w-auto">
          <span aria-hidden="true">{t('ticker')}</span>
          <SearchBox value={filters.ticker} onChange={(ticker) => patch({ ticker })} placeholder={t('tickerPlaceholder')} />
        </div>

        <DateRangeFilter value={{ from: filters.from, to: filters.to }} onChange={(r) => patch({ from: r.from, to: r.to })} />

        <label className="flex w-full flex-col text-xs text-slate-600 sm:w-auto">
          {t('order')}
          <Select value={filters.order} onChange={(e) => patch({ order: e.target.value as GroupOrder })} className="w-full sm:w-56" data-testid="pairs-order">
            <option value="account">{t('orderAccount')}</option>
            <option value="security">{t('orderSecurity')}</option>
          </Select>
        </label>

        <Button variant="ghost" onClick={reset} data-testid="pairs-filter-reset">
          {t('reset')}
        </Button>
      </div>

      {pickedSecurities.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={t('securities')}>
          {pickedSecurities.map((s) => (
            <li key={s.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 ps-3 text-sm">
              <Ltr className="font-medium">{s.ticker}</Ltr>
              <button
                type="button"
                className="inline-flex size-9 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200"
                aria-label={t('removeSecurity', { ticker: s.ticker })}
                title={t('removeSecurity', { ticker: s.ticker })}
                onClick={() => patch({ securityIds: filters.securityIds.filter((x) => x !== s.id) })}
              >
                <X className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-slate-500">{t('dateHint')}</p>
    </div>
  );
}
