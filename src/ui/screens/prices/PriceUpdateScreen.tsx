// Price Update (עדכון שערי מניות, spec §9.11): fast serial manual price entry.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { nowInJerusalem } from '../../../domain/dates';
import { toMoney } from '../../../domain/money';
import type { AccountFilter } from '../../../domain/types';
import type { SecurityRow } from '../../../services/appData';
import { EXCHANGES, setManualPrice } from '../../../services/securities';
import { useAppData, useWrite } from '../../app/env';
import { useSavedState, useUi } from '../../app/uiStore';
import { DataTable, type Column } from '../../components/DataTable';
import { DateTimeCell, ManualIcon, SecurityCell, SecurityPrice } from '../../components/display';
import { AccountSelect, DateRangeFilter, defaultDateRange, inDateRange, SearchBox, type DateRange } from '../../components/filters';
import { Alert, Checkbox, Ltr, ScreenHeader, Select } from '../../components/ui';
import { describeError } from '../../errors';
import { matchesSearch } from '../securities/securityFilters';
import { NewPriceInput } from './NewPriceInput';

interface PriceFilters {
  search: string;
  exchange: string;
  range: DateRange;
  /** Securities never priced have no date; include them so the owner can price them. */
  includeNever: boolean;
}

/** The Jerusalem calendar date of an ISO timestamp, for the date-range filter. */
const jerusalemDate = (iso: string) => nowInJerusalem(new Date(iso)).date;

export function PriceUpdateScreen() {
  const { t } = useTranslation('prices');
  const data = useAppData();
  const { run, error } = useWrite();
  const pageSize = useUi((s) => s.pageSize);
  const globalAccount = useUi((s) => s.accountFilter);
  const [account, setAccount] = useState<AccountFilter>(globalAccount);
  const [initial] = useState<PriceFilters>(() => ({ search: '', exchange: 'ALL', range: defaultDateRange(), includeNever: true }));
  // Only what the owner changed is stored; defaults (the rolling one-month range) resolve on each render.
  const [filters, setFilters] = useSavedState<Partial<PriceFilters>>('ui.filters.prices', {});
  const [page, setPage] = useState(0);
  const patch = (p: Partial<PriceFilters>) => {
    setFilters((prev) => ({ ...prev, ...p }));
    setPage(0);
  };
  const f = { ...initial, ...filters };

  const rows = useMemo(() => {
    if (!data) return [];
    const ff = { ...initial, ...filters };
    const held =
      account === 'ALL' ? null : new Set(data.holdings.filter((h) => h.accountId === account && h.quantity.gt(0)).map((h) => h.securityId));
    return data.securities.filter(
      (s) =>
        matchesSearch(s, ff.search) &&
        (ff.exchange === 'ALL' || s.exchange === ff.exchange) &&
        (held === null || held.has(s.id)) &&
        (s.priceUpdatedAt ? inDateRange(jerusalemDate(s.priceUpdatedAt), ff.range) : ff.includeNever || (!ff.range.from && !ff.range.to)),
    );
  }, [data, filters, initial, account]);

  // Serial entry: the on-screen order (all pages), the inputs, and the row to focus next.
  const sortedRef = useRef<SecurityRow[]>([]);
  const onSortedRows = useCallback((r: SecurityRow[]) => {
    sortedRef.current = r;
  }, []);
  const inputs = useRef(new Map<number, HTMLInputElement>());
  const register = useCallback((id: number, el: HTMLInputElement | null) => {
    if (el) inputs.current.set(id, el);
    else inputs.current.delete(id);
  }, []);
  const [focusId, setFocusId] = useState<number | null>(null);

  const moveAfter = useCallback((id: number) => {
    const order = sortedRef.current;
    const next = order[order.findIndex((s) => s.id === id) + 1];
    if (next) setFocusId(next.id);
    else inputs.current.get(id)?.blur();
  }, []);

  const save = useCallback(
    async (id: number, price: number) => {
      // Pick the next row from the order the owner saw, before the save re-sorts anything.
      const order = sortedRef.current;
      const next = order[order.findIndex((s) => s.id === id) + 1];
      const ok = await run(async (env) => {
        await setManualPrice(env, id, price);
        return true;
      });
      if (!ok) return false;
      if (next) setFocusId(next.id);
      return true;
    },
    [run],
  );

  // Focus the target row's input, first moving to its page if needed.
  useEffect(() => {
    if (focusId === null) return;
    const idx = sortedRef.current.findIndex((s) => s.id === focusId);
    if (idx < 0) {
      setFocusId(null);
      return;
    }
    const target = Math.floor(idx / pageSize);
    if (target !== page) {
      setPage(target);
      return;
    }
    const el = inputs.current.get(focusId);
    el?.focus();
    el?.select();
    setFocusId(null);
  }, [focusId, page, pageSize]);

  const columns = useMemo<Column<SecurityRow>[]>(
    () => [
      // Ticker and name share one column on screen; the export keeps them apart.
      {
        id: 'security',
        header: `${t('col.ticker')} / ${t('col.name')}`,
        cell: (s) => <SecurityCell ticker={s.ticker} name={s.name} />,
        sortValue: (s) => s.ticker,
        noExport: true,
      },
      { id: 'name', header: t('col.name'), cell: () => null, sortValue: (s) => s.name, exportOnly: true },
      { id: 'ticker', header: t('col.ticker'), cell: () => null, sortValue: (s) => s.ticker, exportOnly: true },
      {
        id: 'exchange',
        header: t('col.exchange'),
        cell: (s) => t(`common:exchange.${s.exchange}`),
        sortValue: (s) => t(`common:exchange.${s.exchange}`),
        compact: 'hide',
      },
      { id: 'industry', header: t('col.industry'), cell: (s) => s.industry ?? '', sortValue: (s) => s.industry, wrap: true, compact: 'hide' },
      {
        id: 'updatedAt',
        header: t('col.updatedAt'),
        cell: (s) =>
          s.priceUpdatedAt ? (
            <DateTimeCell iso={s.priceUpdatedAt} extra={s.priceSource === 'MANUAL' && <ManualIcon title={t('common:price.manual')} />} />
          ) : (
            ''
          ),
        sortValue: (s) => s.priceUpdatedAt,
        exportValue: (s) => (s.priceUpdatedAt ? { dateTime: s.priceUpdatedAt } : null),
      },
      { id: 'referenceNo', header: t('col.referenceNo'), cell: (s) => <Ltr>{s.referenceNo ?? ''}</Ltr>, sortValue: (s) => s.referenceNo, compact: 'hide' },
      {
        id: 'price',
        header: t('col.price'),
        cell: (s) => <SecurityPrice security={s} />,
        sortValue: (s) => (s.currentPrice === null ? null : toMoney(s.currentPrice, s.currency).toNumber()),
        // In money as on screen (ILA agorot → ILS), with the on-screen 2–4 decimals.
        exportValue: (s) => (s.currentPrice === null ? null : toMoney(s.currentPrice, s.currency).toDecimalPlaces(6).toNumber()),
        exportFormat: '#,##0.00####',
        align: 'end',
      },
      {
        id: 'newPrice',
        header: t('col.newPrice'),
        noExport: true,
        cell: (s) => <NewPriceInput security={s} register={register} onSave={save} onSkip={moveAfter} />,
      },
    ],
    [t, register, save, moveAfter],
  );

  if (!data) return <p>{t('common:common.loading')}</p>;

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('title')} />
      <p className="text-sm text-slate-600">{t('help')}</p>
      {error !== null && <Alert>{describeError(error, t).message}</Alert>}
      <div className="flex flex-wrap items-end gap-2">
        <SearchBox value={f.search} onChange={(search) => patch({ search })} placeholder={t('searchPlaceholder')} />
        <label className="flex flex-col text-xs text-slate-600">
          {t('filter.account')}
          <AccountSelect
            accounts={data.accounts}
            value={account}
            onChange={(v) => {
              setAccount(v);
              setPage(0);
            }}
            className="w-44"
          />
        </label>
        <label className="flex flex-col text-xs text-slate-600">
          {t('filter.exchange')}
          <Select className="w-40" value={f.exchange} onChange={(e) => patch({ exchange: e.target.value })} data-testid="prices-filter-exchange">
            <option value="ALL">{t('common:filter.all')}</option>
            {EXCHANGES.map((x) => (
              <option key={x} value={x}>
                {t(`common:exchange.${x}`)}
              </option>
            ))}
          </Select>
        </label>
        <DateRangeFilter value={f.range} onChange={(range) => patch({ range })} />
        <Checkbox
          label={t('filter.includeNever')}
          checked={f.includeNever}
          onChange={(e) => patch({ includeNever: e.target.checked })}
          data-testid="prices-include-never"
        />
      </div>
      <DataTable
        screen="prices"
        testId="prices-table"
        exportName="prices"
        rows={rows}
        columns={columns}
        rowKey={(s) => s.id}
        defaultSort={{ id: 'name', desc: false }}
        onSortedRows={onSortedRows}
        page={page}
        onPageChange={setPage}
      />
    </div>
  );
}
