// Watchlist (מניות במעקב, spec §9.6): watched securities with an optional price alert, newest
// first; reached alerts are highlighted. Add, edit, delete, and add a task for the security.
import { ArrowDown, ArrowUp, ListPlus, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { moneyCurrencyOf, toMoney } from '../../../domain/money';
import { watchAlertReached } from '../../../domain/reminders';
import type { WatchItem } from '../../../domain/types';
import { deleteWatchItem } from '../../../services/watchlist';
import { useAppData, useWrite } from '../../app/env';
import { useSavedState } from '../../app/uiStore';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { CurrencySymbol, Pct, PriceDisplay, SecurityCell } from '../../components/display';
import { DateRangeFilter, SearchBox } from '../../components/filters';
import { Alert, Button, Checkbox, cx, Input, Ltr, ScreenHeader } from '../../components/ui';
import { describeError } from '../../errors';
import { formatDate } from '../../format';
import { defaultWatchFilters, effectiveDirection, filterWatchlist, pctToAlert, rememberSavedWatchItem, savedWatchItem, type WatchFilters } from './watchList';

const PRICE_FMT = '#,##0.00####';
const PCT_FMT = '0.00';

export function WatchlistScreen() {
  const { t } = useTranslation('watchlist');
  const data = useAppData();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { run, error } = useWrite();
  const today = nowInJerusalem().date;
  // Only what the owner changed is stored; the rolling one-month default resolves each render.
  const [saved, setFilters] = useSavedState<Partial<WatchFilters>>('ui.filters.watchlist', {});
  const filters = useMemo<WatchFilters>(() => ({ ...defaultWatchFilters(today), ...saved }), [saved, today]);
  // The item saved last stays visible even when the filters would hide it.
  const [keepId, setKeepId] = useState<number | null>(() => savedWatchItem());
  const patch = (p: Partial<WatchFilters>) => {
    rememberSavedWatchItem(null);
    setKeepId(null);
    setFilters((prev) => ({ ...prev, ...p }));
  };

  const rows = useMemo(() => (data ? filterWatchlist(data.watchlist, filters, data.securityMap, keepId) : []), [data, filters, keepId]);

  const columns = useMemo<Column<WatchItem>[]>(() => {
    if (!data) return [];
    const sec = (w: WatchItem) => data.securityMap.get(w.securityId);
    const price = (w: WatchItem) => sec(w)?.currentPrice ?? null;
    const unit = (w: WatchItem) => sec(w)?.currency ?? 'USD';
    const money = (v: number | null, w: WatchItem) => (v === null ? null : toMoney(v, unit(w)).toDecimalPlaces(6).toNumber());
    const dirLabel = (w: WatchItem) => {
      const d = effectiveDirection(w, price(w));
      return d ? t(`direction.${d}`) : '';
    };
    return [
      {
        id: 'addedDate',
        header: t('col.addedDate'),
        cell: (w) => <Ltr>{formatDate(w.addedDate)}</Ltr>,
        // Date, then id, so that same-day items keep newest first.
        sortValue: (w) => `${w.addedDate} ${String(w.id).padStart(12, '0')}`,
        exportValue: (w) => ({ date: w.addedDate }),
      },
      // Ticker and name share one column on screen; the export keeps them apart.
      {
        id: 'security',
        header: `${t('col.ticker')} / ${t('col.name')}`,
        cell: (w) => (sec(w) ? <SecurityCell ticker={sec(w)!.ticker} name={sec(w)!.name} /> : ''),
        sortValue: (w) => sec(w)?.ticker,
        noExport: true,
      },
      { id: 'name', header: t('col.name'), cell: () => null, sortValue: (w) => sec(w)?.name, exportOnly: true },
      { id: 'ticker', header: t('col.ticker'), cell: () => null, sortValue: (w) => sec(w)?.ticker, exportOnly: true },
      {
        // Prices are in this currency (agorot shown and exported as ₪).
        id: 'currency',
        header: t('col.currency'),
        cell: (w) => (sec(w) ? <CurrencySymbol currency={moneyCurrencyOf(sec(w)!.currency)} /> : ''),
        sortValue: (w) => (sec(w) ? t(`common:currency.${moneyCurrencyOf(sec(w)!.currency)}`) : null),
        align: 'center',
      },
      {
        id: 'alertPrice',
        header: t('col.alertPrice'),
        // The arrow is the alert's direction: up = reached at or above the price, down = at or below.
        cell: (w) => {
          const d = effectiveDirection(w, price(w));
          const Arrow = d === 'BELOW' ? ArrowDown : ArrowUp;
          return (
            <span className="inline-flex items-center gap-1" dir="ltr">
              {d && <Arrow className={cx('size-4 shrink-0', d === 'BELOW' ? 'text-loss' : 'text-gain')} role="img" aria-label={t(`directionWord.${d}`)} />}
              <PriceDisplay price={w.alertPrice} unit={unit(w)} />
            </span>
          );
        },
        sortValue: (w) => money(w.alertPrice, w),
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      {
        id: 'currentPrice',
        header: t('col.currentPrice'),
        cell: (w) => (price(w) === null ? <span className="text-slate-400">{t('common:price.never')}</span> : <PriceDisplay price={price(w)} unit={unit(w)} />),
        sortValue: (w) => money(price(w), w),
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      { id: 'direction', header: t('col.direction'), cell: () => null, exportOnly: true, sortValue: dirLabel, exportValue: (w) => dirLabel(w) || null },
      {
        id: 'pct',
        header: t('col.pct'),
        cell: (w) => <Pct value={pctToAlert(w.alertPrice, price(w))} />,
        sortValue: (w) => pctToAlert(w.alertPrice, price(w)),
        exportValue: (w) => {
          const p = pctToAlert(w.alertPrice, price(w));
          return p === null ? null : Math.round(p * 100) / 100;
        },
        exportFormat: PCT_FMT,
        align: 'end',
      },
      {
        id: 'notes',
        header: t('col.notes'),
        cell: (w) => <span className="whitespace-pre-line">{w.notes ?? ''}</span>,
        wrap: true,
        sortValue: (w) => w.notes,
      },
    ];
  }, [data, t]);

  if (!data) return <p>{t('common:common.loading')}</p>;

  const reached = (w: WatchItem) => watchAlertReached(w, data.securityMap.get(w.securityId)?.currentPrice ?? null);

  async function remove(w: WatchItem) {
    const s = data?.securityMap.get(w.securityId);
    const ok = await confirm({
      message: t('delete.message', { name: s ? `${s.ticker} — ${s.name}` : `#${w.securityId}` }),
      danger: true,
      confirmLabel: t('common:action.delete'),
    });
    if (ok) await run((env) => deleteWatchItem(env, w.id));
  }

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('title')}>
        <Button variant="primary" onClick={() => navigate('/watchlist/new')} data-testid="watch-add">
          <Plus className="size-4" />
          {t('add')}
        </Button>
      </ScreenHeader>

      {error !== null && <Alert>{describeError(error, t).message}</Alert>}

      <div className="flex flex-wrap items-end gap-2">
        <SearchBox value={filters.search} onChange={(search) => patch({ search })} placeholder={t('filter.search')} />
        <label className="flex w-full flex-col text-xs text-slate-600 sm:w-48">
          {t('filter.notes')}
          <Input value={filters.notes} onChange={(e) => patch({ notes: e.target.value })} data-testid="watch-filter-notes" />
        </label>
        <DateRangeFilter value={filters.range} onChange={(range) => patch({ range })} />
        <Checkbox label={t('filter.reachedOnly')} checked={filters.reachedOnly} onChange={(e) => patch({ reachedOnly: e.target.checked })} data-testid="watch-filter-reached" />
        <Button
          variant="ghost"
          onClick={() => {
            rememberSavedWatchItem(null);
            setKeepId(null);
            setFilters({});
          }}
        >
          {t('common:filter.clear')}
        </Button>
      </div>

      <DataTable
        screen="watchlist"
        testId="watchlist-table"
        exportName="watchlist"
        rows={rows}
        columns={columns}
        rowKey={(w) => w.id}
        defaultSort={{ id: 'addedDate', desc: true }}
        rowClassName={(w) => (reached(w) ? 'bg-emerald-50! font-medium text-emerald-900 hover:bg-emerald-100!' : undefined)}
        rowTitle={(w) => (reached(w) ? t('reached') : undefined)}
        onRowDoubleClick={(w) => navigate(`/watchlist/${w.id}`)}
        rowActions={(w) => [
          { id: 'edit', label: t('action.edit'), icon: <Pencil className="size-4" />, onSelect: () => navigate(`/watchlist/${w.id}`), testId: `watch-edit-${w.id}`, primary: true },
          { id: 'task', label: t('action.addTask'), icon: <ListPlus className="size-4" />, onSelect: () => navigate(`/tasks/new?security=${w.securityId}`), testId: `watch-task-${w.id}` },
          { id: 'delete', label: t('action.delete'), icon: <Trash2 className="size-4" />, onSelect: () => void remove(w), testId: `watch-delete-${w.id}`, destructive: true },
        ]}
      />
    </div>
  );
}
