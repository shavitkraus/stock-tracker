// (a) Security Activity Report (דוח מניות, spec §9.10 a): every BUY and SELL grouped by security
// with the running position after each action and a summary line per security. The figures come
// from activityRows.ts (see the comments there for the date-filter and summary semantics).
// Rendered inside the Reports tab, so no screen header here. Filters are remembered in settings.
import { AlertTriangle } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { nowInJerusalem } from '../../../../domain/dates';
import { dec, round6, roundMoney, toMoney, type Decimal } from '../../../../domain/money';
import { accountsInScope } from '../../../../domain/portfolio';
import type { Currency } from '../../../../domain/types';
import type { TxRecord } from '../../../../db/repositories/rows';
import type { SecurityRow } from '../../../../services/appData';
import { useAppData } from '../../../app/env';
import { useSavedState, useUi } from '../../../app/uiStore';
import { DataTable, type Column, type TotalsRow } from '../../../components/DataTable';
import { AccountChip, CurrencySymbol, Money, Pct, PriceDisplay, Quantity, SecurityCell } from '../../../components/display';
import { AccountSelect, DateRangeFilter, SearchBox } from '../../../components/filters';
import { Alert, Button, cx, Ltr } from '../../../components/ui';
import type { ExportCell } from '../../../export/excel';
import { formatDate, formatMoney, formatQuantity } from '../../../format';
import { activityReport, resolveActivityFilters, type ActivityFilters, type ActivityRow } from './activityRows';

type Row = ActivityRow<TxRecord, SecurityRow>;

const MONEY_FMT = '#,##0.00';
const QTY_FMT = '#,##0.######';
const PRICE_FMT = '#,##0.00####';
const PCT_FMT = '0.00';

const moneyCell = (v: Decimal | null | undefined): ExportCell => (v === null || v === undefined ? null : roundMoney(v).toNumber());
const pctCell = (v: Decimal | null | undefined): ExportCell => (v === null || v === undefined ? null : v.toDecimalPlaces(2).toNumber());
const qtyCell = (v: Decimal | number | null | undefined): ExportCell => (v === null || v === undefined ? null : round6(dec(v)).toNumber());

export function ActivityReport() {
  const { t } = useTranslation('reportActivity');
  const data = useAppData();
  const globalAccount = useUi((s) => s.accountFilter);
  const today = nowInJerusalem().date;
  // Only what the owner changed is stored; the account falls back to the global filter and the
  // date range to the rolling month (spec §7.1, §7.3), as on Stop Loss and Transactions.
  const [saved, setFilters] = useSavedState<Partial<ActivityFilters>>('ui.filters.reportActivity', {});
  // A remembered account that was deleted falls back to the global filter.
  const accountIds = useMemo(() => new Set(data?.accountMap.keys() ?? []), [data]);
  const filters = useMemo<ActivityFilters>(
    () => resolveActivityFilters(saved, today, globalAccount, accountIds),
    [saved, today, globalAccount, accountIds],
  );
  const patch = (p: Partial<ActivityFilters>) => setFilters((prev) => ({ ...prev, ...p }));
  const allAccounts = filters.account === 'ALL';

  const report = useMemo(
    () =>
      data
        ? activityReport({
            transactions: data.transactions,
            securities: data.securityMap,
            scope: accountsInScope(data.accounts, filters.account),
            filters,
            today,
            accountName: (id) => data.accountMap.get(id)?.name,
          })
        : null,
    [data, filters, today],
  );

  const hasTrades = useMemo(() => data?.transactions.some((tx) => tx.type === 'BUY' || tx.type === 'SELL') ?? false, [data]);

  const columns = useMemo<Column<Row>[]>(() => {
    if (!data) return [];
    const cur = (r: Row): Currency => r.moneyCurrency;
    const summaryOnly = <V,>(r: Row, f: (s: Extract<Row, { kind: 'summary' }>) => V): V | null => (r.kind === 'summary' ? f(r) : null);
    const actionOnly = <V,>(r: Row, f: (a: Extract<Row, { kind: 'action' }>) => V): V | null => (r.kind === 'action' ? f(r) : null);
    const cols: (Column<Row> | false)[] = [
      {
        // Sticky first column: ticker and name, so a group stays identifiable while scrolling
        // sideways. The export keeps the name in its own column.
        id: 'ticker',
        header: `${t('col.ticker')} / ${t('col.name')}`,
        exportHeader: t('col.ticker'),
        exportValue: (r) => (r.kind === 'summary' ? t('summaryOf', { ticker: r.security.ticker }) : r.security.ticker),
        cell: (r) =>
          r.kind === 'summary' ? (
            <span className="inline-flex items-center gap-1">
              {t('summary')} <Ltr className="font-semibold">{r.security.ticker}</Ltr>
            </span>
          ) : (
            <SecurityCell ticker={r.security.ticker} name={r.security.name} />
          ),
      },
      {
        id: 'name',
        header: t('col.name'),
        exportValue: (r) => r.security.name,
        cell: () => null,
        exportOnly: true,
      },
      {
        id: 'currency',
        header: t('col.currency'),
        exportValue: (r) => t(`common:currency.${cur(r)}`),
        cell: (r) => <CurrencySymbol currency={cur(r)} />,
        align: 'center',
        compact: 'hide',
      },
      allAccounts && {
        id: 'account',
        header: t('col.account'),
        exportValue: (r) => actionOnly(r, (a) => data.accountMap.get(a.tx.accountId)?.name ?? null),
        cell: (r) => actionOnly(r, (a) => <AccountChip account={data.accountMap.get(a.tx.accountId)} />),
      },
      {
        id: 'date',
        header: t('col.date'),
        exportValue: (r) => actionOnly(r, (a) => ({ date: a.tx.tradeDate })),
        cell: (r) => actionOnly(r, (a) => <Ltr className="tabular-nums">{formatDate(a.tx.tradeDate)}</Ltr>),
      },
      {
        id: 'action',
        header: t('col.action'),
        exportValue: (r) =>
          actionOnly(r, (a) =>
            a.unmatched.gt(0) ? `${actionLabel(a.tx)} · ${t('unmatched', { quantity: formatQuantity(a.unmatched) })}` : actionLabel(a.tx),
          ),
        cell: (r) => actionOnly(r, (a) => <span className={a.tx.type === 'SELL' ? 'text-amber-800' : 'text-petrol-800'}>{actionLabel(a.tx)}</span>),
      },
      {
        id: 'quantity',
        header: t('col.quantity'),
        align: 'end',
        exportValue: (r) => actionOnly(r, (a) => qtyCell(a.tx.quantity)),
        exportFormat: QTY_FMT,
        cell: (r) => actionOnly(r, (a) => <Quantity value={a.tx.quantity} />),
      },
      {
        id: 'price',
        header: t('col.price'),
        align: 'end',
        exportValue: (r) => actionOnly(r, (a) => (a.tx.price === null ? null : toMoney(a.tx.price, a.security.currency).toDecimalPlaces(6).toNumber())),
        exportFormat: PRICE_FMT,
        cell: (r) => actionOnly(r, (a) => <PriceDisplay price={a.tx.price} unit={a.security.currency} />),
      },
      {
        // One column for both directions (owner, 2026-12-08): a buy is money out (−, red), a sale
        // money in (+, blue). The summary row shows both totals. The export keeps the two columns.
        id: 'flow',
        header: `${t('col.bought')} / ${t('col.sold')}`,
        align: 'end',
        noExport: true,
        sortValue: (r) => (r.kind === 'summary' ? null : (r.tx.type === 'BUY' ? -1 : 1) * r.amount.toNumber()),
        cell: (r) =>
          r.kind === 'summary' ? (
            <span className="inline-flex flex-col items-end leading-tight">
              {!r.bought.isZero() && <SignedFlow value={r.bought} sign="-" currency={cur(r)} />}
              {!r.sold.isZero() && <SignedFlow value={r.sold} sign="+" currency={cur(r)} />}
            </span>
          ) : (
            <SignedFlow value={r.amount} sign={r.tx.type === 'BUY' ? '-' : '+'} currency={cur(r)} />
          ),
      },
      {
        id: 'bought',
        header: t('col.bought'),
        exportOnly: true,
        compact: 'hide',
        align: 'end',
        exportValue: (r) => (r.kind === 'summary' ? moneyCell(r.bought) : r.tx.type === 'BUY' ? moneyCell(r.amount) : null),
        exportFormat: MONEY_FMT,
        cell: (r) =>
          r.kind === 'summary' ? <Money value={r.bought} currency={cur(r)} /> : r.tx.type === 'BUY' ? <Money value={r.amount} currency={cur(r)} /> : null,
      },
      {
        id: 'sold',
        header: t('col.sold'),
        exportOnly: true,
        compact: 'hide',
        align: 'end',
        exportValue: (r) => (r.kind === 'summary' ? moneyCell(r.sold) : r.tx.type === 'SELL' ? moneyCell(r.amount) : null),
        exportFormat: MONEY_FMT,
        cell: (r) =>
          r.kind === 'summary' ? <Money value={r.sold} currency={cur(r)} /> : r.tx.type === 'SELL' ? <Money value={r.amount} currency={cur(r)} /> : null,
      },
      {
        id: 'fees',
        header: t('col.fees'),
        align: 'end',
        exportValue: (r) => (r.fees.isZero() ? null : moneyCell(r.fees)),
        exportFormat: MONEY_FMT,
        cell: (r) => (r.fees.isZero() ? null : <Money value={r.fees} currency={cur(r)} />),
      },
      {
        id: 'quantityAfter',
        header: t('col.quantityAfter'),
        compact: 'hide',
        align: 'end',
        exportValue: (r) => qtyCell(r.quantityAfter),
        exportFormat: QTY_FMT,
        cell: (r) => <Quantity value={r.quantityAfter} />,
      },
      {
        id: 'avgCost',
        header: t('col.avgCost'),
        compact: 'hide',
        align: 'end',
        exportValue: (r) => (r.avgCostAfter === null ? null : toMoney(r.avgCostAfter, r.security.currency).toDecimalPlaces(6).toNumber()),
        exportFormat: PRICE_FMT,
        cell: (r) => <PriceDisplay price={r.avgCostAfter} unit={r.security.currency} />,
      },
      {
        id: 'invested',
        header: t('col.invested'),
        compact: 'hide',
        align: 'end',
        exportValue: (r) => moneyCell(r.investedAfter),
        exportFormat: MONEY_FMT,
        cell: (r) => <Money value={r.investedAfter} currency={cur(r)} />,
      },
      {
        id: 'currentPrice',
        header: t('col.currentPrice'),
        compact: 'hide',
        align: 'end',
        exportValue: (r) =>
          summaryOnly(r, (s) => (s.security.currentPrice === null ? null : toMoney(s.security.currentPrice, s.security.currency).toDecimalPlaces(6).toNumber())),
        exportFormat: PRICE_FMT,
        cell: (r) =>
          summaryOnly(r, (s) =>
            s.security.currentPrice === null ? <span className="text-slate-400">{t('common:price.never')}</span> : <PriceDisplay price={s.security.currentPrice} unit={s.security.currency} />,
          ),
      },
      {
        id: 'unrealised',
        header: t('col.unrealised'),
        align: 'end',
        exportValue: (r) => moneyCell(r.unrealised),
        exportFormat: MONEY_FMT,
        cell: (r) => <Money value={r.unrealised} currency={cur(r)} change />,
      },
      {
        id: 'unrealisedPct',
        header: t('col.unrealisedPct'),
        compact: 'hide',
        align: 'end',
        exportValue: (r) => pctCell(r.unrealisedPct),
        exportFormat: PCT_FMT,
        cell: (r) => <Pct value={r.unrealisedPct} change />,
      },
      {
        id: 'realised',
        header: t('col.realised'),
        align: 'end',
        // A number cell; the "no matching buy" marker is exported in the (text) action column.
        exportValue: (r) => moneyCell(r.realised),
        exportFormat: MONEY_FMT,
        cell: (r) =>
          r.kind === 'action' && r.unmatched.gt(0) ? (
            <span className="inline-flex items-center gap-1" data-testid={`ra-unmatched-${r.tx.id}`}>
              <Money value={r.realised} currency={cur(r)} change />
              <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 text-xs font-medium text-amber-900">
                <AlertTriangle className="size-3.5" aria-hidden />
                {t('unmatched', { quantity: formatQuantity(r.unmatched) })}
              </span>
            </span>
          ) : (
            <Money value={r.realised} currency={cur(r)} change />
          ),
      },
      {
        id: 'realisedPct',
        header: t('col.realisedPct'),
        compact: 'hide',
        align: 'end',
        exportValue: (r) => pctCell(r.realisedPct),
        exportFormat: PCT_FMT,
        cell: (r) => <Pct value={r.realisedPct} change />,
      },
      {
        id: 'totalPl',
        header: t('col.totalPl'),
        align: 'end',
        exportValue: (r) => summaryOnly(r, (s) => moneyCell(s.totalPl)),
        exportFormat: MONEY_FMT,
        cell: (r) => summaryOnly(r, (s) => <Money value={s.totalPl} currency={cur(r)} change />),
      },
      {
        id: 'totalPct',
        header: t('col.totalPct'),
        align: 'end',
        exportValue: (r) => summaryOnly(r, (s) => pctCell(s.totalPct)),
        exportFormat: PCT_FMT,
        cell: (r) => summaryOnly(r, (s) => <Pct value={s.totalPct} change />),
      },
    ];
    function actionLabel(tx: TxRecord): string {
      return tx.type === 'BUY' && tx.isOpening ? t('opening') : t(`common:txType.${tx.type}`);
    }
    return cols.filter((c): c is Column<Row> => c !== false);
  }, [data, t, allAccounts]);

  // Grand totals per currency (never adding ILS and USD together).
  const totals = useMemo<TotalsRow[]>(
    () =>
      (report?.totals ?? []).map((g) => {
        const label = t('grandTotal', { currency: t(`common:currency.${g.currency}`) });
        const m = (v: Decimal) => <Money value={v} currency={g.currency} />;
        return {
          key: g.currency,
          cells: {
            ticker: <span title={g.unpricedCount > 0 ? t('unpricedHint', { count: g.unpricedCount }) : undefined}>{label}</span>,
            currency: t(`common:currency.${g.currency}`),
            bought: m(g.bought),
            sold: m(g.sold),
            fees: g.fees.isZero() ? null : m(g.fees),
            unrealised: m(g.unrealised),
            realised: m(g.realised),
            totalPl: m(g.totalPl),
          },
          exportCells: {
            ticker: label,
            currency: t(`common:currency.${g.currency}`),
            bought: moneyCell(g.bought),
            sold: moneyCell(g.sold),
            fees: g.fees.isZero() ? null : moneyCell(g.fees),
            unrealised: moneyCell(g.unrealised),
            realised: moneyCell(g.realised),
            totalPl: moneyCell(g.totalPl),
          },
        };
      }),
    [report, t],
  );

  if (!data || !report) return <p>{t('common:common.loading')}</p>;

  const rowClass = (r: Row): string | undefined =>
    r.kind === 'summary'
      ? 'bg-slate-100! font-semibold border-b-2! border-slate-300! hover:bg-slate-200!'
      : cx(r.accountBreak && 'border-t border-dashed border-slate-300') || undefined;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-white p-3" data-testid="ra-filters">
        <div className="flex w-full flex-col text-xs text-slate-600 sm:w-auto">
          <span aria-hidden="true">{t('security')}</span>
          <SearchBox value={filters.search} onChange={(search) => patch({ search })} placeholder={t('searchPlaceholder')} />
        </div>
        <label className="flex w-full flex-col text-xs text-slate-600 sm:w-auto">
          {t('common:filter.account')}
          <AccountSelect accounts={data.accounts} value={filters.account} onChange={(account) => patch({ account })} className="w-full sm:w-48" />
        </label>
        <DateRangeFilter value={filters.range} onChange={(range) => patch({ range })} />
        <Button variant="ghost" onClick={() => setFilters({})} data-testid="ra-filter-reset">
          {t('resetFilters')}
        </Button>
      </div>

      <p className="text-xs text-slate-500">{t('help')}</p>

      {report.unmatchedCount > 0 && (
        <Alert kind="warning">
          <span data-testid="ra-unmatched-note">{t('unmatchedNote', { count: report.unmatchedCount })}</span>
        </Alert>
      )}

      {!hasTrades ? (
        <p className="rounded-lg border border-line bg-white p-6 text-center text-slate-500" data-testid="ra-empty">
          {t('noTrades')}
        </p>
      ) : (
        <DataTable
          screen="reportActivity"
          testId="ra-table"
          exportName="security-activity"
          rows={report.rows}
          columns={columns}
          rowKey={(r) => r.key}
          rowClassName={rowClass}
          totals={totals}
        />
      )}
    </div>
  );
}

/** A buy or sale amount with its direction: − in red for money out, + in blue for money in. */
function SignedFlow({ value, sign, currency }: { value: Decimal; sign: '-' | '+'; currency: Currency }) {
  return (
    <Ltr className={cx('tabular-nums', sign === '-' ? 'text-loss' : 'text-blue-700')}>
      {sign === '-' ? '−' : '+'}
      {formatMoney(value.abs(), currency)}
    </Ltr>
  );
}
