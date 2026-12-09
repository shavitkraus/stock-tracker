// Transactions log (לוג פעילות, spec §9.3): every transaction including orders, filtered and
// sorted newest first; add, edit and delete (with confirmation).
import { FileInput, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { dec, round6, roundMoney } from '../../../domain/money';
import { orderDisplayStatus } from '../../../domain/orders';
import { TX_TYPES, type TxType } from '../../../domain/types';
import type { TxRecord } from '../../../db/repositories/rows';
import { deleteTransaction, type SaveEffects } from '../../../services/transactions';
import { useAppData, useWrite } from '../../app/env';
import { useSavedState, useUi } from '../../app/uiStore';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { AccountChip, CurrencySymbol, DateTimeCell, ManualIcon, Money, PriceDisplay, Quantity, SecurityCell } from '../../components/display';
import { AccountSelect, DateRangeFilter, NumberRange } from '../../components/filters';
import { Alert, Button, cx, Input, Ltr, ScreenHeader, Select } from '../../components/ui';
import { describeError } from '../../errors';
import { formatDate, formatMoney, formatQuantity } from '../../format';
import { EffectNoteList } from './EffectNotes';
import { effectNotes, isOrderType } from './txForm';
import { cashEffectLegs, chronoSortValue, defaultLogFilters, matchesLogFilters, moneyPrice, type TxLogFilters } from './txLog';

const MONEY_FMT = '#,##0.00';
const QTY_FMT = '#,##0.######';
/** Prices are shown with 2–4 decimals (formatPrice); the export keeps the same precision. */
const PRICE_FMT = '#,##0.00####';

/** A stored money amount as a number rounded like the engine (2 dp); zero/empty stays empty, as on screen. */
const feeCell = (v: number) => (v ? roundMoney(dec(v)).toNumber() : null);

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
  // A remembered filter wins; fields added later fall back to the defaults.
  const filters = useMemo<TxLogFilters>(() => ({ ...defaultLogFilters(today, globalAccount), ...saved }), [saved, today, globalAccount]);
  const [deleted, setDeleted] = useState<SaveEffects | null>(null);
  const patch = (p: Partial<TxLogFilters>) => setFilters((prev) => ({ ...prev, ...p }));

  const rows = useMemo(
    () => (data ? data.transactions.filter((tx) => matchesLogFilters(tx, filters, data.securityMap)) : []),
    [data, filters],
  );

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

  const columns = useMemo<Column<TxRecord>[]>(() => {
    if (!data) return [];
    const sec = (tx: TxRecord) => (tx.securityId !== null ? data.securityMap.get(tx.securityId) : undefined);
    const currencyText = (tx: TxRecord): string | null =>
      tx.type === 'FX_CONVERSION' && tx.fxFromCurrency && tx.fxToCurrency
        ? t('fxPair', { from: t(`common:currency.${tx.fxFromCurrency}`), to: t(`common:currency.${tx.fxToCurrency}`) })
        : tx.currency
          ? t(`common:currency.${tx.currency}`)
          : null;
    return [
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
        sortValue: (tx) => t(`common:txType.${tx.type}`),
        // Orders: the status shown under the expiry date goes here, so the expiry exports as a real date.
        exportValue: (tx) => {
          const label = t(`common:txType.${tx.type}`);
          if (!isOrderType(tx.type)) return label;
          const st = orderDisplayStatus(tx, sec(tx)?.currentPrice ?? null, today);
          return [label, t(`common:orderStatus.${st.status}`), st.triggered ? t('triggered') : null].filter(Boolean).join(' · ');
        },
        cell: (tx) => (
          <span className="inline-flex items-center gap-1">
            {t(`common:txType.${tx.type}`)}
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
        sortValue: (tx) => tx.quantity,
        exportValue: (tx) => (tx.quantity === null ? null : round6(dec(tx.quantity)).toNumber()),
        exportFormat: QTY_FMT,
        cell: (tx) => (tx.quantity === null ? null : <Quantity value={tx.quantity} />),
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
        compact: 'hide',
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
      {
        id: 'order',
        header: t('col.order'),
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
  }, [data, t, today]);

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
  const typeOptions = TX_TYPES as readonly TxType[];

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('title')}>
        <Button variant="primary" onClick={() => navigate('/transactions/new')} data-testid="tx-add">
          <Plus className="size-4" />
          {t('add')}
        </Button>
      </ScreenHeader>

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-white p-3" data-testid="tx-filters">
        <DateRangeFilter value={filters.range} onChange={(range) => patch({ range })} />
        <label className="flex flex-col text-xs text-slate-600">
          {t('common:filter.account')}
          <AccountSelect accounts={data.accounts} value={filters.account} onChange={(account) => patch({ account })} className="w-48" />
        </label>
        <label className="flex flex-col text-xs text-slate-600">
          {t('col.type')}
          <Select className="w-48" value={filters.type} onChange={(e) => patch({ type: e.target.value as TxType | 'ALL' })} data-testid="tx-filter-type">
            <option value="ALL">{t('common:filter.all')}</option>
            {typeOptions.map((ty) => (
              <option key={ty} value={ty}>
                {t(`common:txType.${ty}`)}
              </option>
            ))}
          </Select>
        </label>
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

      <DataTable
        screen="transactions"
        testId="tx-table"
        exportName="transactions"
        rows={rows}
        columns={columns}
        rowKey={(tx) => tx.id}
        defaultSort={{ id: 'date', desc: true }}
        rowClassName={(tx) => (isOrderType(tx.type) ? 'italic bg-amber-50/60 text-slate-700' : undefined)}
        onRowDoubleClick={(tx) => navigate(`/transactions/${tx.id}`)}
        rowActions={(tx) => [
          {
            id: 'edit',
            label: t('common:action.edit'),
            icon: <Pencil className="size-4" />,
            onSelect: () => navigate(`/transactions/${tx.id}`),
            testId: `tx-edit-${tx.id}`,
            primary: true,
          },
          {
            id: 'delete',
            label: t('common:action.delete'),
            icon: <Trash2 className="size-4 text-loss" />,
            onSelect: () => void onDelete(tx),
            testId: `tx-delete-${tx.id}`,
            destructive: true,
          },
        ]}
      />
    </div>
  );
}
