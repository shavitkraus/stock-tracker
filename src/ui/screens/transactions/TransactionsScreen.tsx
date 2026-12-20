// Transactions log (לוג פעילות, spec §9.3): every transaction including orders, and
// the opening, closing and expiry of options, filtered and sorted newest first; add, edit and
// delete (with confirmation).
import { FileInput, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { dec, round6, roundMoney, type CurrencyPair } from '../../../domain/money';
import { orderDisplayStatus } from '../../../domain/orders';
import { optionBrokerName } from '../../../domain/options';
import type { Currency } from '../../../domain/types';
import { cashBalancesAfter } from '../../../domain/cash';
import type { TxRecord } from '../../../db/repositories/rows';
import { deleteTransaction, type SaveEffects } from '../../../services/transactions';
import { useAppData, useWrite } from '../../app/env';
import { useSavedState, useUi } from '../../app/uiStore';
import { DataTable, defaultExportValue, type Column, type SortValue } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { AccountChip, CurrencySymbol, DateTimeCell, ManualIcon, Money, PriceDisplay, Quantity, SecurityCell } from '../../components/display';
import { DateRangeFilter, MultiSelect, NumberRange } from '../../components/filters';
import { Alert, Button, cx, Input, Ltr, ScreenHeader } from '../../components/ui';
import { describeError } from '../../errors';
import type { ExportCell } from '../../export/excel';
import { formatDate, formatMoney, formatQuantity, formatRate } from '../../format';
import { txTypeLabel } from '../../txLabel';
import { EffectNoteList } from './EffectNotes';
import { effectNotes, isOrderType } from './txForm';
import {
  cashEffectLegs,
  chronoSortValue,
  defaultLogFilters,
  fxDeal,
  LOG_TYPES,
  logQuantity,
  matchesLogFilters,
  matchesOptionEvent,
  moneyPrice,
  OPTION_EVENT_TYPES,
  optionEvents,
  optionSortValue,
  savedTypes,
  type LogType,
  type OptionEvent,
  type OptionEventType,
  type TxLogFilters,
} from './txLog';

const MONEY_FMT = '#,##0.00';
const QTY_FMT = '#,##0.######';
/** Prices are shown with 2–4 decimals (formatPrice); the export keeps the same precision. */
const PRICE_FMT = '#,##0.00####';

/** A stored money amount as a number rounded like the engine (2 dp); zero/empty stays empty, as on screen. */
const feeCell = (v: number) => (v ? roundMoney(dec(v)).toNumber() : null);

/** A line of the log: a transaction, or the opening / closing / expiry of an option. */
type LogRow = { key: string; tx: TxRecord; event?: undefined } | { key: string; tx?: undefined; event: OptionEvent };

const editPath = (r: LogRow) => (r.tx ? `/transactions/${r.tx.id}` : `/options/${r.event.option.id}`);
const isOptionType = (ty: LogType): ty is OptionEventType => (OPTION_EVENT_TYPES as readonly LogType[]).includes(ty);

/** What a column shows for an option's line; `value` is sorted and, unless `exportValue` is given, exported. */
interface OptionCell {
  value: (e: OptionEvent) => SortValue;
  exportValue?: (e: OptionEvent) => ExportCell;
  cell?: (e: OptionEvent) => ReactNode;
}

/** The transaction columns extended to option lines; a column without an option cell stays empty there. */
function withOptions(columns: readonly Column<TxRecord>[], cells: Partial<Record<string, OptionCell>>): Column<LogRow>[] {
  return columns.map(({ cell, sortValue, exportValue, title, ...c }) => {
    const o = cells[c.id];
    return {
      ...c,
      cell: (r) => (r.tx ? cell(r.tx) : (o?.cell ?? o?.value)?.(r.event)),
      sortValue: (r) => (r.tx ? sortValue?.(r.tx) : o?.value(r.event)),
      exportValue: (r) =>
        r.tx
          ? exportValue
            ? exportValue(r.tx)
            : defaultExportValue(sortValue?.(r.tx))
          : o?.exportValue
            ? o.exportValue(r.event)
            : defaultExportValue(o?.value(r.event)),
      title: title && ((r) => (r.tx ? title(r.tx) : undefined)),
    };
  });
}

export function TransactionsScreen() {
  const { t } = useTranslation('transactions');
  const data = useAppData();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { run, error, setError } = useWrite();
  const globalAccount = useUi((s) => s.accountFilter);
  const today = nowInJerusalem().date;
  // Only what the owner changed is stored; defaults (the rolling one-month range, the global
  // account) resolve on each render so they never freeze at the day of the first change.
  const [saved, setFilters] = useSavedState<Partial<TxLogFilters>>('ui.filters.transactions', {});
  // A remembered filter wins, except the account: that is always the one picked in the top bar.
  const filters = useMemo<TxLogFilters>(() => ({ ...defaultLogFilters(today, globalAccount), ...saved, types: savedTypes(saved), account: globalAccount }), [saved, today, globalAccount]);
  const [deleted, setDeleted] = useState<SaveEffects | null>(null);
  // Opened from an import: exactly the transactions it loaded, whatever the filters and the account.
  const [params, setParams] = useSearchParams();
  const batch = params.has('batch') ? Number(params.get('batch')) : null;
  const patch = (p: Partial<TxLogFilters>) => setFilters((prev) => ({ ...prev, ...p }));

  const rows = useMemo(
    (): LogRow[] =>
      data && batch !== null
        ? data.transactions.filter((tx) => tx.importBatchId === batch).map((tx) => ({ key: `tx:${tx.id}`, tx }))
        : data
          ? [
              ...data.transactions.filter((tx) => matchesLogFilters(tx, filters, data.securityMap)).map((tx) => ({ key: `tx:${tx.id}`, tx })),
              ...optionEvents(data.options)
                .filter((e) => matchesOptionEvent(e, filters, data.securityMap))
                .map((event) => ({ key: event.ref, event })),
            ]
          : [],
    [data, filters, batch],
  );

  // Over the whole history, so the filters never change a balance.
  const balances = useMemo(() => (data ? cashBalancesAfter(data.transactions, data.options, data.securityMap) : new Map<string, CurrencyPair>()), [data]);

  const names = useMemo(
    () => ({
      account: (id: number) => data?.accountMap.get(id)?.name,
      security: (id: number) => {
        const s = data?.securityMap.get(id);
        return s ? `${s.ticker} — ${s.name}` : undefined;
      },
    }),
    [data],
  );

  const columns = useMemo<Column<LogRow>[]>(() => {
    if (!data) return [];
    const sec = (tx: TxRecord) => (tx.securityId !== null ? data.securityMap.get(tx.securityId) : undefined);
    const currencyText = (tx: TxRecord): string | null =>
      tx.type === 'FX_CONVERSION' && tx.fxFromCurrency && tx.fxToCurrency
        ? t('fxPair', { from: t(`common:currency.${tx.fxFromCurrency}`), to: t(`common:currency.${tx.fxToCurrency}`) })
        : tx.currency
          ? t(`common:currency.${tx.currency}`)
          : null;
    const typeText = (tx: TxRecord) => (tx.isShort ? t('shortSale') : tx.isOpening ? t('transferIn') : txTypeLabel(t, tx.type, tx.amount));
    const txColumns: Column<TxRecord>[] = [
      {
        // Date and the optional time on two lines; the export keeps the time in its own column
        // next to a real date cell.
        id: 'date',
        header: `${t('col.date')} / ${t('fields.tradeTime')}`,
        exportHeader: t('col.date'),
        sortValue: chronoSortValue,
        // The sort key is a composite chrono key; export the trade date itself as a date cell.
        exportValue: (tx) => ({ date: tx.tradeDate }),
        cell: (tx) => (
          <DateTimeCell
            date={tx.tradeDate}
            time={tx.tradeTime}
            extra={
              tx.importBatchId !== null && (
                <span title={t('imported')}>
                  <FileInput className="size-3.5 text-slate-400" aria-label={t('imported')} />
                </span>
              )
            }
          />
        ),
      },
      {
        id: 'time',
        header: t('fields.tradeTime'),
        sortValue: (tx) => tx.tradeTime,
        cell: () => null,
        exportOnly: true,
      },
      {
        id: 'account',
        header: t('col.account'),
        sortValue: (tx) => data.accountMap.get(tx.accountId)?.name,
        cell: (tx) => <AccountChip account={data.accountMap.get(tx.accountId)} />,
      },
      {
        id: 'type',
        header: t('col.type'),
        sortValue: typeText,
        // Orders: the status shown under the expiry date goes here, so the expiry exports as a real date.
        exportValue: (tx) => {
          const label = typeText(tx);
          if (!isOrderType(tx.type)) return label;
          const st = orderDisplayStatus(tx, sec(tx)?.currentPrice ?? null, today);
          return [label, t(`common:orderStatus.${st.status}`), st.triggered ? t('triggered') : null].filter(Boolean).join(' · ');
        },
        cell: (tx) => (
          <span className="inline-flex items-center gap-1">
            {typeText(tx)}
            {isOrderType(tx.type) && tx.orderIsManual && <ManualIcon title={t('manual')} />}
          </span>
        ),
      },
      {
        // Ticker and name share one column on screen; the export keeps them apart.
        id: 'security',
        header: `${t('col.ticker')} / ${t('col.name')}`,
        sortValue: (tx) => sec(tx)?.ticker,
        noExport: true,
        cell: (tx) => {
          const s = sec(tx);
          return s ? <SecurityCell ticker={s.ticker} name={s.name} /> : null;
        },
      },
      { id: 'name', header: t('col.name'), sortValue: (tx) => sec(tx)?.name, cell: () => null, exportOnly: true },
      { id: 'ticker', header: t('col.ticker'), sortValue: (tx) => sec(tx)?.ticker, cell: () => null, exportOnly: true },
      {
        id: 'quantity',
        header: t('col.quantity'),
        align: 'end',
        sortValue: (tx) => logQuantity(tx)?.toNumber() ?? null,
        exportValue: (tx) => {
          const q = logQuantity(tx);
          return q === null ? null : round6(q).toNumber();
        },
        exportFormat: QTY_FMT,
        // A conversion: the dollars converted; its price is the rate.
        cell: (tx) => {
          const fx = fxDeal(tx);
          if (fx) return <Money value={fx.usd} currency="USD" />;
          return tx.quantity === null ? null : <Quantity value={tx.quantity} />;
        },
      },
      {
        id: 'price',
        header: t('col.price'),
        align: 'end',
        sortValue: (tx) => moneyPrice(tx, data.securityMap)?.toNumber(),
        // In money as on screen (ILA agorot → ILS), with the on-screen precision.
        exportValue: (tx) => moneyPrice(tx, data.securityMap)?.toDecimalPlaces(6).toNumber() ?? null,
        exportFormat: PRICE_FMT,
        cell: (tx) => {
          const fx = fxDeal(tx);
          if (fx) return fx.rate === null ? null : <span title={t('fxRateHint')}><Ltr className="tabular-nums">{`₪${formatRate(fx.rate)}`}</Ltr></span>;
          const s = sec(tx);
          return s && tx.price !== null ? <PriceDisplay price={tx.price} unit={s.currency} /> : null;
        },
      },
      {
        id: 'currency',
        header: t('col.currency'),
        sortValue: (tx) => tx.currency,
        exportValue: currencyText,
        align: 'center',
        compact: 'hide',
        cell: (tx) =>
          tx.type === 'FX_CONVERSION' && tx.fxFromCurrency && tx.fxToCurrency ? (
            <span title={currencyText(tx) ?? undefined}>
              {t('fxPair', { from: t(`common:currencySymbol.${tx.fxFromCurrency}`), to: t(`common:currencySymbol.${tx.fxToCurrency}`) })}
            </span>
          ) : (
            <CurrencySymbol currency={tx.currency} />
          ),
      },
      {
        id: 'commission',
        header: t('col.commission'),
        align: 'end',
        sortValue: (tx) => tx.commission,
        exportValue: (tx) => feeCell(tx.commission),
        exportFormat: MONEY_FMT,
        cell: (tx) => (tx.commission ? <Money value={tx.commission} currency={tx.currency} /> : null),
      },
      {
        id: 'otherFee',
        header: t('col.otherFee'),
        compact: 'hide',
        align: 'end',
        sortValue: (tx) => tx.otherFee,
        exportValue: (tx) => feeCell(tx.otherFee),
        exportFormat: MONEY_FMT,
        cell: (tx) => (tx.otherFee ? <Money value={tx.otherFee} currency={tx.currency} /> : null),
      },
      {
        id: 'cash',
        header: t('col.cashEffect'),
        align: 'end',
        sortValue: (tx) => cashEffectLegs(tx, data.securityMap).legs[0]?.amount.toNumber(),
        // One leg: the signed number (its currency is in the currency column). Two legs (currency
        // conversion, account update) cannot be one number, so they export as the on-screen text.
        exportValue: (tx) => {
          const { reset, legs } = cashEffectLegs(tx, data.securityMap);
          if (legs.length === 0) return null;
          if (legs.length === 1 && !reset) return roundMoney(legs[0]!.amount).toNumber();
          const text = legs.map((l) => formatMoney(roundMoney(l.amount), l.currency)).join(' / ');
          return reset ? `${t('resetTo')} ${text}` : text;
        },
        exportFormat: MONEY_FMT,
        cell: (tx) => {
          const { reset, legs } = cashEffectLegs(tx, data.securityMap);
          if (legs.length === 0) return null;
          return (
            <span className="inline-flex flex-col items-end" title={reset ? t('resetHint') : undefined}>
              {reset && <span className="text-xs text-slate-500">{t('resetTo')}</span>}
              {legs.map((l) => (
                <Money key={l.currency} value={l.amount} currency={l.currency} />
              ))}
            </span>
          );
        },
      },
      ...(['ILS', 'USD'] as const).map((c): Column<TxRecord> => ({
        // Cash left in the row's account after the action, one column per currency.
        id: `balance${c}`,
        header: t(`col.balance${c}`),
        align: 'end',
        sortValue: (tx) => balances.get(`tx:${tx.id}`)?.[c].toNumber() ?? null,
        exportValue: (tx) => {
          const b = balances.get(`tx:${tx.id}`);
          return b ? roundMoney(b[c]).toNumber() : null;
        },
        exportFormat: MONEY_FMT,
        cell: (tx) => <Money value={balances.get(`tx:${tx.id}`)?.[c]} currency={c} />,
      })),
      {
        id: 'order',
        header: t('col.order'),
        hideBelow: 900,
        sortValue: (tx) => (isOrderType(tx.type) ? tx.orderExpiryDate : null),
        // The status is exported with the type; this column is the expiry as a real date.
        exportHeader: t('fields.orderExpiryDate'),
        exportValue: (tx) => (isOrderType(tx.type) && tx.orderExpiryDate ? { date: tx.orderExpiryDate } : null),
        cell: (tx) => {
          if (!isOrderType(tx.type)) return null;
          const st = orderDisplayStatus(tx, sec(tx)?.currentPrice ?? null, today);
          return (
            <span className={cx('inline-flex flex-col', st.expiring && 'text-loss')}>
              <Ltr className="tabular-nums">{formatDate(tx.orderExpiryDate)}</Ltr>
              <span className="text-xs">
                {t(`common:orderStatus.${st.status}`)}
                {st.triggered && <span className="ms-1 rounded bg-amber-200 px-1 text-amber-900">{t('triggered')}</span>}
              </span>
            </span>
          );
        },
      },
      {
        id: 'notes',
        header: t('col.notes'),
        sortValue: (tx) => tx.notes,
        wrap: true,
        compact: 'hide',
        cell: (tx) => tx.notes,
      },
    ];

    const under = (e: OptionEvent) => data.securityMap.get(e.option.underlyingSecurityId);
    const optionName = (e: OptionEvent) => optionBrokerName(under(e)?.ticker ?? '?', e.option.expiryDate, e.option.strike, e.option.optionType);
    const eventText = (e: OptionEvent) => [t(`optionEvent.${e.type}`), e.side && t(`options:side.${e.side}`)].filter(Boolean).join(' – ');
    const balanceCell = (c: Currency): OptionCell => {
      const of = (e: OptionEvent) => balances.get(e.ref)?.[c];
      return {
        value: (e) => of(e)?.toNumber(),
        exportValue: (e) => {
          const b = of(e);
          return b ? roundMoney(b).toNumber() : null;
        },
        cell: (e) => <Money value={of(e)} currency={c} />,
      };
    };
    return withOptions(txColumns, {
      date: { value: optionSortValue, exportValue: (e) => ({ date: e.date }), cell: (e) => <DateTimeCell date={e.date} time={e.time} /> },
      time: { value: (e) => e.time },
      account: {
        value: (e) => data.accountMap.get(e.option.accountId)?.name,
        cell: (e) => <AccountChip account={data.accountMap.get(e.option.accountId)} />,
      },
      type: {
        value: eventText,
        cell: (e) => (
          <span className="flex flex-col leading-tight">
            {t(`optionEvent.${e.type}`)}
            {e.side && <span className="text-xs text-slate-500">{t(`options:side.${e.side}`)}</span>}
          </span>
        ),
      },
      security: { value: optionName, cell: (e) => <SecurityCell ticker={optionName(e)} name={under(e)?.name} /> },
      name: { value: optionName },
      ticker: { value: (e) => under(e)?.ticker },
      quantity: { value: (e) => e.quantity.toNumber(), cell: (e) => <Quantity value={e.quantity} /> },
      price: { value: (e) => e.price, cell: (e) => <PriceDisplay price={e.price} unit="USD" /> },
      currency: { value: () => 'USD', exportValue: () => t('common:currency.USD'), cell: () => <CurrencySymbol currency="USD" /> },
      commission: {
        value: (e) => e.commission,
        exportValue: (e) => feeCell(e.commission),
        cell: (e) => (e.commission ? <Money value={e.commission} currency="USD" /> : null),
      },
      cash: {
        value: (e) => (e.cash.isZero() ? null : roundMoney(e.cash).toNumber()),
        cell: (e) => (e.cash.isZero() ? null : <Money value={e.cash} currency="USD" />),
      },
      balanceILS: balanceCell('ILS'),
      balanceUSD: balanceCell('USD'),
      notes: { value: (e) => e.option.notes },
    });
  }, [data, t, today, balances]);

  if (!data) return null;

  async function onDelete(tx: TxRecord) {
    const s = tx.securityId !== null ? data!.securityMap.get(tx.securityId) : undefined;
    const what = [t(`common:txType.${tx.type}`), formatDate(tx.tradeDate), s?.ticker, tx.quantity !== null ? formatQuantity(tx.quantity) : formatMoney(tx.amount, tx.currency)]
      .filter(Boolean)
      .join(' · ');
    const ok = await confirm({
      message: (
        <>
          <p>{t('common:confirm.delete', { what })}</p>
          <p className="mt-1 text-slate-500">{t('common:confirm.irreversible')}</p>
        </>
      ),
      confirmLabel: t('common:action.delete'),
      danger: true,
    });
    if (!ok) return;
    setDeleted(null);
    const effects = await run((env) => deleteTransaction(env, tx.id));
    if (effects) setDeleted(effects);
  }

  const notes = deleted ? effectNotes(deleted) : [];

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('title')}>
        <Button variant="primary" onClick={() => navigate('/transactions/new')} data-testid="tx-add">
          <Plus className="size-4" />
          {t('add')}
        </Button>
      </ScreenHeader>

      {batch !== null && (
        <Alert kind="info">
          <span className="flex flex-wrap items-center justify-between gap-2" data-testid="tx-batch">
            {t('batch.shown', { count: rows.length })}
            <Button size="sm" onClick={() => setParams({}, { replace: true })} data-testid="tx-batch-clear">
              {t('batch.all')}
            </Button>
          </span>
        </Alert>
      )}
      <div hidden={batch !== null} className={cx('flex-wrap items-end gap-3 rounded-lg border border-line bg-white p-3', batch === null && 'flex')} data-testid="tx-filters">
        <DateRangeFilter value={filters.range} onChange={(range) => patch({ range })} />
        <div className="flex flex-col text-xs text-slate-600">
          <span aria-hidden="true">{t('col.type')}</span>
          <MultiSelect
            label={t('col.type')}
            className="w-48"
            options={LOG_TYPES.map((ty) => ({ value: ty, label: isOptionType(ty) ? t(`optionEvent.${ty}`) : t(`common:txType.${ty}`) }))}
            value={filters.types}
            onChange={(types) => patch({ types })}
            testId="tx-filter-type"
          />
        </div>
        <label className="flex flex-col text-xs text-slate-600">
          {t('col.ticker')}
          <Input className="w-28" dir="ltr" value={filters.ticker} onChange={(e) => patch({ ticker: e.target.value })} data-testid="tx-filter-ticker" />
        </label>
        <label className="flex flex-col text-xs text-slate-600">
          {t('col.name')}
          <Input className="w-44" value={filters.name} onChange={(e) => patch({ name: e.target.value })} data-testid="tx-filter-name" />
        </label>
        <NumberRange label={t('col.quantity')} value={filters.quantity} onChange={(quantity) => patch({ quantity })} />
        <NumberRange label={t('col.price')} value={filters.price} onChange={(price) => patch({ price })} />
        <Button variant="ghost" onClick={() => setFilters({})} data-testid="tx-filter-reset">
          {t('resetFilters')}
        </Button>
      </div>

      {error !== null && (
        <Alert kind="error">
          <span className="flex items-start justify-between gap-2">
            <span>
              {t('deleteFailed')}: {describeError(error, t, names).message}
            </span>
            <button type="button" className="text-xs underline" onClick={() => setError(null)}>
              {t('common:action.close')}
            </button>
          </span>
        </Alert>
      )}
      {deleted && (
        <Alert kind={notes.some((n) => n.kind === 'warning') ? 'warning' : 'success'}>
          <p>{t('common:common.deleted')}</p>
          <EffectNoteList notes={notes} />
        </Alert>
      )}

      <p className="text-xs text-slate-500">{t('balanceHelp')}</p>

      <DataTable
        dense
        screen="transactions"
        testId="tx-table"
        exportName="transactions"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.key}
        defaultSort={{ id: 'date', desc: true }}
        rowClassName={(r) => (r.tx && isOrderType(r.tx.type) ? 'italic bg-amber-50/60 text-slate-700' : undefined)}
        onRowDoubleClick={(r) => navigate(editPath(r))}
        rowActions={(r) => [
          {
            id: 'edit',
            label: t('common:action.edit'),
            icon: <Pencil className="size-4" />,
            onSelect: () => navigate(editPath(r)),
            testId: r.tx ? `tx-edit-${r.tx.id}` : `tx-option-${r.key.replace(':', '-')}`,
            primary: true,
          },
          // An option is deleted on the Options screen: a line here is only one side of it.
          ...(r.tx
            ? [
                {
                  id: 'delete',
                  label: t('common:action.delete'),
                  icon: <Trash2 className="size-4 text-loss" />,
                  onSelect: () => void onDelete(r.tx),
                  testId: `tx-delete-${r.tx.id}`,
                  destructive: true,
                },
              ]
            : []),
        ]}
      />
    </div>
  );
}
