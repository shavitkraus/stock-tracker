// Stop Loss screen (spec §9.5, §8.6): Stop Loss and Trailing Stop Loss orders with the holding's
// buy price, the current price and the distances between them; add, edit, delete and execute.
// Filters and sort are remembered in settings, so returning from an edit keeps them.
import { Pencil, Plus, Trash2, Zap } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { dec, moneyCurrencyOf, round6, toMoney, type Decimal } from '../../../domain/money';
import { accountsInScope } from '../../../domain/portfolio';
import type { QuoteUnit } from '../../../domain/types';
import type { TxRecord } from '../../../db/repositories/rows';
import type { SecurityRow } from '../../../services/appData';
import { getSetting } from '../../../services/settings';
import { deleteTransaction, executeOrder, type SaveEffects } from '../../../services/transactions';
import { useAppData, useEnv, useWrite } from '../../app/env';
import { useSavedState, useUi } from '../../app/uiStore';
import { DataTable, type Column } from '../../components/DataTable';
import { Modal, useConfirm } from '../../components/Dialog';
import { AccountChip, CurrencySymbol, ManualIcon, Pct, PriceDisplay, Quantity, SecurityCell } from '../../components/display';
import { AccountSelect, SearchBox } from '../../components/filters';
import { Alert, Button, Checkbox, cx, Field, Input, Ltr, ScreenHeader } from '../../components/ui';
import { describeError, type NameLookup } from '../../errors';
import { formatDate, formatPrice, formatQuantity, parseNumberInput } from '../../format';
import { EffectNoteList } from '../transactions/EffectNotes';
import { effectNotes } from '../transactions/txForm';
import { addOrderPath, defaultStopLossFilters, stopLossRows, type StopLossFilters, type StopLossRow } from './stopLossRows';

type Row = StopLossRow<TxRecord, SecurityRow>;

const QTY_FMT = '#,##0.######';
/** Prices are shown with 2–4 decimals; the export keeps the same precision. */
const PRICE_FMT = '#,##0.00####';
const PCT_FMT = '0.00';

/** A quote-unit price in money (ILA agorot → ILS), as a number for sorting and export. */
const moneyNumber = (price: number | Decimal | null | undefined, unit: QuoteUnit): number | null =>
  price === null || price === undefined ? null : toMoney(price, unit).toDecimalPlaces(6).toNumber();

/** "₪6.00" / "$12.50" as plain text (for the export). */
function priceText(price: number, unit: QuoteUnit): string {
  return `${moneyCurrencyOf(unit) === 'USD' ? '$' : '₪'}${formatPrice(toMoney(price, unit))}`;
}

const pctExport = (v: Decimal | null) => (v === null ? null : v.toDecimalPlaces(2).toNumber());

export function StopLossScreen() {
  const { t } = useTranslation('stopLoss');
  // Service errors name transaction fields; describe them with the form's labels.
  const { t: tTx } = useTranslation('transactions');
  const data = useAppData();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { run, error, setError } = useWrite();
  const globalAccount = useUi((s) => s.accountFilter);
  const today = nowInJerusalem().date;
  // Only what the owner changed is stored; the account falls back to the global filter.
  const [saved, setFilters] = useSavedState<Partial<StopLossFilters>>('ui.filters.stopLoss', {});
  const filters = useMemo<StopLossFilters>(() => ({ ...defaultStopLossFilters(globalAccount), ...saved }), [saved, globalAccount]);
  const patch = (p: Partial<StopLossFilters>) => setFilters((prev) => ({ ...prev, ...p }));
  const [executing, setExecuting] = useState<Row | null>(null);
  const [result, setResult] = useState<{ kind: 'deleted' | 'executed'; effects: SaveEffects; row: Row } | null>(null);

  const rows = useMemo<Row[]>(
    () =>
      data
        ? stopLossRows({
            transactions: data.transactions,
            holdings: data.holdings,
            securities: data.securityMap,
            scope: accountsInScope(data.accounts, filters.account),
            filters,
            today,
          })
        : [],
    [data, filters, today],
  );

  const names = useMemo<NameLookup>(
    () => ({
      account: (id) => data?.accountMap.get(id)?.name,
      security: (id) => {
        const s = data?.securityMap.get(id);
        return s ? `${s.ticker} — ${s.name}` : undefined;
      },
    }),
    [data],
  );

  const columns = useMemo<Column<Row>[]>(() => {
    if (!data) return [];
    const statusText = (r: Row) => [t(`common:orderStatus.${r.status}`), r.triggered ? t('triggered') : null].filter(Boolean).join(' · ');
    const tslText = (r: Row): string | null => {
      const o = r.order;
      if (o.type !== 'TRAILING_STOP_LOSS' || o.tslRefPrice === null) return null;
      const unit = r.security.currency;
      const step =
        o.tslStepValue === null ? '' : o.tslStepType === 'AMOUNT' ? priceText(o.tslStepValue, unit) : `${formatQuantity(o.tslStepValue)}%`;
      return step ? `${priceText(o.tslRefPrice, unit)} / ${step}` : priceText(o.tslRefPrice, unit);
    };
    return [
      {
        id: 'expiry',
        header: t('col.expiry'),
        // No expiry sorts last (empty values stay last in both directions).
        sortValue: (r) => r.order.orderExpiryDate,
        exportValue: (r) => (r.order.orderExpiryDate ? { date: r.order.orderExpiryDate } : null),
        cell: (r) =>
          r.order.orderExpiryDate ? (
            <Ltr className={cx('tabular-nums', r.expiring && 'font-medium text-red-700')}>{formatDate(r.order.orderExpiryDate)}</Ltr>
          ) : (
            <span className="text-slate-400">{t('noExpiry')}</span>
          ),
      },
      {
        id: 'account',
        header: t('col.account'),
        sortValue: (r) => data.accountMap.get(r.order.accountId)?.name,
        cell: (r) => <AccountChip account={data.accountMap.get(r.order.accountId)} />,
      },
      {
        // Ticker and name share one column on screen; the export keeps them apart.
        id: 'tickerName',
        header: `${t('col.ticker')} / ${t('col.security')}`,
        sortValue: (r) => r.security.ticker,
        noExport: true,
        cell: (r) => <SecurityCell ticker={r.security.ticker} name={r.security.name} />,
      },
      { id: 'security', header: t('col.security'), sortValue: (r) => r.security.name, cell: () => null, exportOnly: true },
      { id: 'ticker', header: t('col.ticker'), sortValue: (r) => r.security.ticker, cell: () => null, exportOnly: true },
      {
        // Prices below are in this currency (agorot shown and exported as ₪).
        id: 'currency',
        header: t('col.currency'),
        sortValue: (r) => t(`common:currency.${moneyCurrencyOf(r.security.currency)}`),
        exportValue: (r) => t(`common:currency.${moneyCurrencyOf(r.security.currency)}`),
        cell: (r) => <CurrencySymbol currency={moneyCurrencyOf(r.security.currency)} />,
        align: 'center',
        compact: 'hide',
      },
      {
        id: 'type',
        header: t('col.type'),
        sortValue: (r) => t(`type.${r.order.type}`),
        exportValue: (r) => t(`common:txType.${r.order.type}`),
        cell: (r) => <span title={t(`common:txType.${r.order.type}`)}>{t(`type.${r.order.type}`)}</span>,
      },
      {
        id: 'manual',
        header: t('col.manual'),
        compact: 'hide',
        align: 'center',
        sortValue: (r) => (r.order.orderIsManual ? 1 : 0),
        exportValue: (r) => (r.order.orderIsManual ? t('manualShort') : t('automatic')),
        cell: (r) =>
          r.order.orderIsManual ? (
            <span title={t('manual')}>
              <ManualIcon title={t('manual')} />
            </span>
          ) : null,
      },
      {
        id: 'quantity',
        header: t('col.quantity'),
        align: 'end',
        sortValue: (r) => r.order.quantity,
        exportValue: (r) => (r.order.quantity === null ? null : round6(dec(r.order.quantity)).toNumber()),
        exportFormat: QTY_FMT,
        cell: (r) => (r.order.quantity === null ? null : <Quantity value={r.order.quantity} />),
      },
      {
        id: 'buyPrice',
        header: t('col.buyPrice'),
        compact: 'hide',
        align: 'end',
        sortValue: (r) => moneyNumber(r.buyPrice, r.security.currency),
        exportFormat: PRICE_FMT,
        cell: (r) => <PriceDisplay price={r.buyPrice} unit={r.security.currency} />,
      },
      {
        id: 'currentPrice',
        header: t('col.currentPrice'),
        align: 'end',
        sortValue: (r) => moneyNumber(r.security.currentPrice, r.security.currency),
        exportFormat: PRICE_FMT,
        cell: (r) => <PriceDisplay price={r.security.currentPrice} unit={r.security.currency} />,
      },
      {
        id: 'stopPrice',
        header: t('col.stopPrice'),
        align: 'end',
        sortValue: (r) => moneyNumber(r.order.price, r.security.currency),
        exportFormat: PRICE_FMT,
        cell: (r) => <PriceDisplay price={r.order.price} unit={r.security.currency} className={r.triggered ? 'font-semibold' : undefined} />,
      },
      {
        id: 'pctBuyCurrent',
        header: t('col.pctBuyCurrent'),
        compact: 'hide',
        align: 'end',
        sortValue: (r) => r.pctBuyToCurrent?.toNumber(),
        exportValue: (r) => pctExport(r.pctBuyToCurrent),
        exportFormat: PCT_FMT,
        cell: (r) => <Pct value={r.pctBuyToCurrent} />,
      },
      {
        id: 'pctBuyStop',
        header: t('col.pctBuyStop'),
        compact: 'hide',
        align: 'end',
        sortValue: (r) => r.pctBuyToStop?.toNumber(),
        exportValue: (r) => pctExport(r.pctBuyToStop),
        exportFormat: PCT_FMT,
        cell: (r) => <Pct value={r.pctBuyToStop} />,
      },
      {
        id: 'pctCurrentStop',
        header: t('col.pctCurrentStop'),
        align: 'end',
        sortValue: (r) => r.pctCurrentToStop?.toNumber(),
        exportValue: (r) => pctExport(r.pctCurrentToStop),
        exportFormat: PCT_FMT,
        cell: (r) => <Pct value={r.pctCurrentToStop} />,
      },
      {
        id: 'tsl',
        header: t('col.tsl'),
        compact: 'hide',
        sortValue: (r) => (r.order.type === 'TRAILING_STOP_LOSS' ? moneyNumber(r.order.tslRefPrice, r.security.currency) : null),
        exportValue: tslText,
        cell: (r) => {
          const o = r.order;
          if (o.type !== 'TRAILING_STOP_LOSS' || o.tslRefPrice === null) return null;
          const unit = r.security.currency;
          return (
            <span className="inline-flex items-center gap-1">
              <PriceDisplay price={o.tslRefPrice} unit={unit} />
              {o.tslStepValue !== null && (
                <>
                  <span className="text-slate-400">/</span>
                  {o.tslStepType === 'AMOUNT' ? (
                    <PriceDisplay price={o.tslStepValue} unit={unit} />
                  ) : (
                    <Ltr className="tabular-nums">{`${formatQuantity(o.tslStepValue)}%`}</Ltr>
                  )}
                </>
              )}
            </span>
          );
        },
      },
      {
        id: 'notes',
        header: t('col.notes'),
        sortValue: (r) => r.order.notes,
        wrap: true,
        compact: 'hide',
        cell: (r) => r.order.notes,
      },
      {
        id: 'status',
        header: t('col.status'),
        sortValue: statusText,
        cell: (r) => (
          <span className="inline-flex items-center gap-1">
            {t(`common:orderStatus.${r.status}`)}
            {r.triggered && (
              <span className="rounded bg-amber-300 px-1.5 text-xs font-semibold text-amber-950" data-testid={`sl-triggered-${r.order.id}`}>
                {t('triggered')}
              </span>
            )}
          </span>
        ),
      },
    ];
  }, [data, t]);

  if (!data) return <p>{t('common:common.loading')}</p>;

  async function onDelete(r: Row) {
    const o = r.order;
    const what = [
      t(`common:txType.${o.type}`),
      r.security.ticker,
      o.quantity !== null ? formatQuantity(o.quantity) : null,
      o.orderExpiryDate ? formatDate(o.orderExpiryDate) : null,
    ]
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
    setResult(null);
    const effects = await run((env) => deleteTransaction(env, o.id));
    if (effects) setResult({ kind: 'deleted', effects, row: r });
  }

  // The headline already says the order was executed; keep only the other effects.
  const notes = result ? effectNotes(result.effects).filter((n) => n.key !== 'effects.executedOrder') : [];
  const rowClass = (r: Row): string | undefined =>
    cx(r.expiring && 'bg-red-50! hover:bg-red-100!', r.triggered && 'font-semibold', r.triggered && !r.expiring && 'bg-amber-50! hover:bg-amber-100!') ||
    undefined;

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('title')}>
        <Button variant="primary" onClick={() => navigate(addOrderPath(filters.account))} data-testid="sl-add">
          <Plus className="size-4" />
          {t('add')}
        </Button>
      </ScreenHeader>

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-white p-3" data-testid="sl-filters">
        <div className="flex w-full flex-col text-xs text-slate-600 sm:w-auto">
          <span aria-hidden="true">{t('security')}</span>
          <SearchBox value={filters.search} onChange={(search) => patch({ search })} placeholder={t('searchPlaceholder')} />
        </div>
        <label className="flex w-full flex-col text-xs text-slate-600 sm:w-auto">
          {t('common:filter.account')}
          <AccountSelect accounts={data.accounts} value={filters.account} onChange={(account) => patch({ account })} className="w-full sm:w-48" />
        </label>
        <Checkbox
          label={t('includeInactive')}
          checked={filters.includeInactive}
          onChange={(e) => patch({ includeInactive: e.target.checked })}
          data-testid="sl-include-inactive"
        />
        <Button variant="ghost" onClick={() => setFilters({})} data-testid="sl-filter-reset">
          {t('resetFilters')}
        </Button>
      </div>

      {error !== null && (
        <Alert kind="error">
          <span className="flex items-start justify-between gap-2">
            <span>
              {t('deleteFailed')}: {describeError(error, tTx, names).message}
            </span>
            <button type="button" className="text-xs underline" onClick={() => setError(null)}>
              {t('common:action.close')}
            </button>
          </span>
        </Alert>
      )}
      {result && (
        <Alert kind={notes.some((n) => n.kind === 'warning') ? 'warning' : 'success'}>
          <span className="flex items-start justify-between gap-2">
            <span>
              <p data-testid="sl-result">
                {result.kind === 'deleted'
                  ? t('common:common.deleted')
                  : t('execute.done', { quantity: formatQuantity(result.row.order.quantity), ticker: result.row.security.ticker })}
              </p>
              <EffectNoteList notes={notes} />
            </span>
            <button type="button" className="text-xs underline" onClick={() => setResult(null)}>
              {t('common:action.close')}
            </button>
          </span>
        </Alert>
      )}

      <DataTable
        screen="stopLoss"
        testId="sl-table"
        exportName="stop-loss"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.order.id}
        defaultSort={{ id: 'expiry', desc: false }}
        rowClassName={rowClass}
        rowTitle={(r) => (r.triggered ? t('triggeredHint') : r.expiring ? t('expiringHint') : undefined)}
        onRowDoubleClick={(r) => navigate(`/transactions/${r.order.id}`)}
        rowActions={(r) => [
          ...(r.executable
            ? [
                {
                  id: 'execute',
                  label: t('action.execute'),
                  icon: <Zap className="size-4 text-petrol-700" />,
                  onSelect: () => {
                    setResult(null);
                    setExecuting(r);
                  },
                  testId: `sl-execute-${r.order.id}`,
                },
              ]
            : []),
          { id: 'edit', label: t('action.edit'), icon: <Pencil className="size-4" />, onSelect: () => navigate(`/transactions/${r.order.id}`), testId: `sl-edit-${r.order.id}`, primary: true },
          { id: 'delete', label: t('action.delete'), icon: <Trash2 className="size-4 text-loss" />, onSelect: () => void onDelete(r), testId: `sl-delete-${r.order.id}`, destructive: true },
        ]}
      />

      {executing && (
        <ExecuteDialog
          row={executing}
          accountName={data.accountMap.get(executing.order.accountId)?.name ?? ''}
          names={names}
          today={today}
          onClose={() => setExecuting(null)}
          onDone={(effects) => {
            setResult({ kind: 'executed', effects, row: executing });
            setExecuting(null);
          }}
        />
      )}
    </div>
  );
}

/** "Confirm" (not "confirm deletion", spec §8.6): asks for the sale date and records the SELL. */
function ExecuteDialog({
  row,
  accountName,
  names,
  today,
  onClose,
  onDone,
}: {
  row: Row;
  accountName: string;
  names: NameLookup;
  today: string;
  onClose: () => void;
  onDone: (effects: SaveEffects) => void;
}) {
  const { t } = useTranslation('stopLoss');
  const { t: tTx } = useTranslation('transactions');
  const { run, error, busy } = useWrite();
  const env = useEnv();
  const [date, setDate] = useState(today);
  // The sale is a normal SELL: it carries the usual commission (§9.4 remembers the last one).
  const [commission, setCommission] = useState('');
  const [touched, setTouched] = useState(false);
  const o = row.order;
  const dateError = touched && !date ? t('execute.dateRequired') : undefined;
  const commissionValue = commission.trim() === '' ? 0 : parseNumberInput(commission);
  const commissionError = touched && (typeof commissionValue !== 'number' || commissionValue < 0) ? t('execute.commissionInvalid') : undefined;

  useEffect(() => {
    let live = true;
    void getSetting<number>(env.db, 'tx.lastCommission').then((v) => {
      if (live && typeof v === 'number') setCommission((cur) => (cur === '' ? String(v) : cur));
    });
    return () => {
      live = false;
    };
  }, [env.db]);

  async function submit() {
    setTouched(true);
    if (!date || typeof commissionValue !== 'number' || commissionValue < 0) return;
    const effects = await run((e) => executeOrder(e, o.id, { date, commission: commissionValue }));
    if (effects) onDone(effects);
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={t('execute.title')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common:action.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy} data-testid="sl-execute-confirm">
            {t('execute.confirm')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p>{t('execute.intro')}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-slate-50 p-3">
          <dt className="text-slate-500">{t('execute.account')}</dt>
          <dd>{accountName}</dd>
          <dt className="text-slate-500">{t('execute.security')}</dt>
          <dd>
            <Ltr className="font-medium">{row.security.ticker}</Ltr> — {row.security.name}
          </dd>
          <dt className="text-slate-500">{t('execute.quantity')}</dt>
          <dd>
            <Quantity value={o.quantity} />
          </dd>
          <dt className="text-slate-500">{t('execute.price')}</dt>
          <dd>
            <PriceDisplay price={o.price} unit={row.security.currency} />
          </dd>
        </dl>
        <Field label={t('execute.date')} error={dateError}>
          {(p) => (
            <Input
              {...p}
              type="date"
              className="w-44"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              data-testid="sl-execute-date"
              autoFocus
            />
          )}
        </Field>
        <Field label={t('execute.commission')} error={commissionError}>
          {(p) => (
            <Input
              {...p}
              dir="ltr"
              inputMode="decimal"
              className="w-32"
              value={commission}
              onChange={(e) => setCommission(e.target.value)}
              data-testid="sl-execute-commission"
            />
          )}
        </Field>
        {error !== null && (
          <Alert kind="error">
            {t('executeFailed')}: {describeError(error, tTx, names).message}
          </Alert>
        )}
      </form>
    </Modal>
  );
}
