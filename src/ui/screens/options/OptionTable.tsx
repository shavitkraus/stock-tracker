// The options table shared by the Options screen and a strategy's screen (SPEC_ADDENDUM §D.3):
// every column of an option, totals in USD over all filtered rows, and the row actions Close,
// Update price (manual, SPEC_ADDENDUM §D.7), Edit and Delete (with confirmation). Broker-style columns:
// position, last price, change %, cost basis, market value, average price, daily and unrealised P/L.
import { AlertTriangle, CircleX, Pencil, Tag, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import type { Decimal } from '../../../domain/money';
import { deleteOption } from '../../../services/options';
import { useAppData, useWrite } from '../../app/env';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { AccountChip, DateTimeCell, Money, Pct, PriceDisplay, Quantity, SecurityCell } from '../../components/display';
import { Alert, cx, Ltr } from '../../components/ui';
import { describeError } from '../../errors';
import { formatDate, formatQuantity } from '../../format';
import { CloseOptionDialog } from './CloseOptionDialog';
import { OptionPriceDialog } from './OptionPriceDialog';
import { displayState, optionTotals, type OptionRow } from './optionRows';
import { PlMoney } from './PlMoney';

const MONEY_FMT = '#,##0.00';
const PRICE_FMT = '#,##0.00####';
const QTY_FMT = '#,##0.######';

const num = (d: Decimal | null): number | null => (d === null ? null : d.toNumber());
/** No manual price entered (SPEC_ADDENDUM §D.7). */
const DASH = <span className="text-slate-400">—</span>;

export function OptionTable({
  rows,
  screen,
  exportName,
  testId,
  showStrategy = true,
}: {
  rows: readonly OptionRow[];
  /** Settings key suffix for the remembered sort. */
  screen: string;
  exportName: string;
  testId?: string;
  showStrategy?: boolean;
}) {
  const { t } = useTranslation('options');
  const data = useAppData();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { run, error, setError } = useWrite();
  const [closing, setClosing] = useState<OptionRow | null>(null);
  const [closedName, setClosedName] = useState<string | null>(null);
  const [pricing, setPricing] = useState<OptionRow | null>(null);

  const totals = useMemo(() => optionTotals(rows), [rows]);

  const columns = useMemo<Column<OptionRow>[]>(() => {
    if (!data) return [];
    const account = (r: OptionRow) => data.accountMap.get(r.option.accountId);
    const stateText = (r: OptionRow) => t(`state.${displayState(r)}`);
    const cols: (Column<OptionRow> | false)[] = [
      {
        id: 'name',
        header: t('col.name'),
        // Broker-style name, the underlying's name below in small type.
        cell: (r) => <SecurityCell ticker={r.brokerName} name={r.underlying?.name} />,
        sortValue: (r) => r.brokerName,
        title: (r) => r.underlying?.name,
        footer: t('totalsLabel'),
        exportFooter: t('totalsLabel'),
      },
      { id: 'underlying', header: t('col.underlying'), cell: () => null, sortValue: (r) => r.underlying?.name, exportOnly: true },
      {
        id: 'account',
        header: t('col.account'),
        cell: (r) => <AccountChip account={account(r)} />,
        sortValue: (r) => account(r)?.name,
      },
      {
        id: 'type',
        header: t('col.type'),
        compact: 'hide',
        cell: (r) => <Ltr>{t(`type.${r.option.optionType}`)}</Ltr>,
        sortValue: (r) => r.option.optionType,
        exportValue: (r) => t(`type.${r.option.optionType}`),
      },
      {
        id: 'side',
        header: t('col.side'),
        // The position's sign already says it.
        compact: 'hide',
        cell: (r) => t(`side.${r.option.side}`),
        sortValue: (r) => t(`side.${r.option.side}`),
      },
      {
        id: 'quantity',
        header: t('col.quantity'),
        // Signed: + bought, − sold; the minus shows to the left of the number (LTR).
        cell: (r) => <Quantity value={r.option.quantity} />,
        sortValue: (r) => r.option.quantity,
        exportFormat: QTY_FMT,
        align: 'end',
      },
      {
        id: 'last',
        header: t('col.last'),
        cell: (r) => (r.lastPrice === null ? DASH : <PriceDisplay price={r.lastPrice} unit="USD" />),
        sortValue: (r) => r.lastPrice,
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      {
        id: 'changePct',
        header: t('col.changePct'),
        cell: (r) => (r.changePct === null ? DASH : <Pct value={r.changePct} change />),
        sortValue: (r) => num(r.changePct),
        // A percentage number (12.5 = 12.5 %), like the other % columns.
        exportValue: (r) => (r.changePct === null ? null : r.changePct.toDecimalPlaces(2).toNumber()),
        exportFormat: '0.00',
        align: 'end',
      },
      {
        id: 'total',
        header: t('col.total'),
        cell: (r) => <Money value={r.total} currency="USD" />,
        sortValue: (r) => r.total.toNumber(),
        exportFormat: MONEY_FMT,
        footer: <Money value={totals.premium} currency="USD" />,
        exportFooter: totals.premium.toNumber(),
        align: 'end',
      },
      {
        id: 'marketValue',
        header: t('col.marketValue'),
        cell: (r) => (r.marketValue === null ? DASH : <Money value={r.marketValue} currency="USD" />),
        sortValue: (r) => num(r.marketValue),
        exportFormat: MONEY_FMT,
        footer: totals.marketValue === null ? null : <Money value={totals.marketValue} currency="USD" />,
        exportFooter: num(totals.marketValue),
        align: 'end',
      },
      {
        id: 'openPrice',
        header: t('col.openPrice'),
        cell: (r) => <PriceDisplay price={r.option.openPrice} unit="USD" />,
        sortValue: (r) => r.option.openPrice,
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      {
        id: 'dailyPl',
        header: t('col.dailyPl'),
        cell: (r) => (r.dailyPl === null ? DASH : <PlMoney value={r.dailyPl} />),
        sortValue: (r) => num(r.dailyPl),
        exportFormat: MONEY_FMT,
        footer: totals.dailyPl === null ? null : <PlMoney value={totals.dailyPl} className="font-semibold" />,
        exportFooter: num(totals.dailyPl),
        align: 'end',
      },
      {
        id: 'unrealisedPl',
        header: t('col.unrealisedPl'),
        cell: (r) => (r.unrealisedPl === null ? DASH : <PlMoney value={r.unrealisedPl} />),
        sortValue: (r) => num(r.unrealisedPl),
        exportFormat: MONEY_FMT,
        footer: totals.unrealisedPl === null ? null : <PlMoney value={totals.unrealisedPl} className="font-semibold" />,
        exportFooter: num(totals.unrealisedPl),
        align: 'end',
      },
      {
        id: 'openDate',
        header: t('col.openDate'),
        compact: 'hide',
        cell: (r) => <DateTimeCell date={r.option.openDate} time={r.option.openTime} />,
        sortValue: (r) => `${r.option.openDate} ${r.option.openTime ?? ''}`,
        exportValue: (r) => ({ date: r.option.openDate }),
      },
      {
        id: 'prevPrice',
        header: t('col.prevPrice'),
        compact: 'hide',
        cell: (r) => (r.state === 'OPEN' ? <PriceDisplay price={r.option.prevPrice} unit="USD" /> : null),
        sortValue: (r) => (r.state === 'OPEN' ? (r.option.prevPrice ?? null) : null),
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      {
        id: 'lastPriceAt',
        header: t('col.lastPriceAt'),
        compact: 'hide',
        cell: (r) => (r.lastPrice === null ? null : <DateTimeCell iso={r.option.lastPriceAt} />),
        sortValue: (r) => (r.lastPrice === null ? null : (r.option.lastPriceAt ?? null)),
      },
      {
        id: 'delta',
        header: t('col.delta'),
        compact: 'hide',
        cell: (r) => <Ltr className="tabular-nums">{formatQuantity(r.option.delta)}</Ltr>,
        sortValue: (r) => r.option.delta,
        align: 'end',
      },
      {
        id: 'iv',
        header: t('col.iv'),
        compact: 'hide',
        // The value is a percentage (45 = 45 %); the export keeps the number, the header says "%".
        cell: (r) => <Ltr className="tabular-nums">{`${formatQuantity(r.option.iv)}%`}</Ltr>,
        sortValue: (r) => r.option.iv,
        align: 'end',
      },
      {
        id: 'expiry',
        header: t('col.expiry'),
        cell: (r) => (
          <Ltr className={cx('tabular-nums', r.state === 'OPEN' && r.pastExpiry && 'font-medium text-red-700')}>{formatDate(r.option.expiryDate)}</Ltr>
        ),
        sortValue: (r) => r.option.expiryDate,
      },
      showStrategy && {
        id: 'strategy',
        header: t('col.strategy'),
        compact: 'hide',
        wrap: true,
        cell: (r) =>
          r.strategy ? (
            <Link to={`/options/strategies/${r.strategy.id}`} className="text-petrol-700 hover:underline" data-testid={`option-strategy-${r.option.id}`}>
              <Ltr>{r.strategy.name}</Ltr>
            </Link>
          ) : null,
        sortValue: (r) => r.strategy?.name,
      },
      {
        id: 'state',
        header: t('col.state'),
        cell: (r) =>
          r.state === 'OPEN' && r.pastExpiry ? (
            <span className="inline-flex items-center gap-1 font-medium text-red-700" title={t('pastExpiryOpen')} data-testid={`option-past-expiry-${r.option.id}`}>
              <AlertTriangle className="size-4 shrink-0" aria-hidden />
              {stateText(r)}
            </span>
          ) : (
            stateText(r)
          ),
        sortValue: stateText,
      },
      {
        id: 'closeDate',
        header: t('col.closeDate'),
        compact: 'hide',
        cell: (r) => <Ltr className="tabular-nums">{formatDate(r.option.closeDate)}</Ltr>,
        sortValue: (r) => r.option.closeDate,
      },
      {
        id: 'closePrice',
        header: t('col.closePrice'),
        compact: 'hide',
        cell: (r) => <PriceDisplay price={r.option.closePrice} unit="USD" />,
        sortValue: (r) => r.option.closePrice,
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      {
        id: 'pl',
        header: t('col.pl'),
        cell: (r) => <PlMoney value={r.realisedPl} />,
        sortValue: (r) => num(r.realisedPl),
        exportFormat: MONEY_FMT,
        footer: totals.closedCount > 0 ? <PlMoney value={totals.realisedPl} className="font-semibold" /> : null,
        exportFooter: totals.closedCount > 0 ? totals.realisedPl.toNumber() : null,
        align: 'end',
      },
      {
        id: 'commissions',
        header: t('col.commissions'),
        compact: 'hide',
        cell: (r) => <Money value={r.commissions} currency="USD" />,
        sortValue: (r) => r.commissions.toNumber(),
        exportFormat: MONEY_FMT,
        footer: <Money value={totals.commissions} currency="USD" />,
        exportFooter: totals.commissions.toNumber(),
        align: 'end',
      },
      {
        id: 'notes',
        header: t('col.notes'),
        compact: 'hide',
        wrap: true,
        cell: (r) => r.option.notes,
        sortValue: (r) => r.option.notes,
      },
    ];
    return cols.filter((c): c is Column<OptionRow> => c !== false);
  }, [data, t, totals, showStrategy]);

  if (!data) return null;

  async function onDelete(r: OptionRow) {
    setClosedName(null);
    const ok = await confirm({
      message: (
        <>
          <p>{t('delete.message')}</p>
          <p className="mt-1">
            <Ltr className="font-medium">{r.name}</Ltr>
          </p>
          <p className="mt-1 text-slate-500">{t('delete.cash')}</p>
          <p className="mt-1 text-slate-500">{t('common:confirm.irreversible')}</p>
        </>
      ),
      confirmLabel: t('common:action.delete'),
      danger: true,
    });
    if (ok) await run((env) => deleteOption(env, r.option.id));
  }

  return (
    <>
      {error !== null && (
        <Alert kind="error">
          <span className="flex items-start justify-between gap-2">
            <span>
              {t('deleteFailed')}: {describeError(error, t).message}
            </span>
            <button type="button" className="text-xs underline" onClick={() => setError(null)}>
              {t('common:action.close')}
            </button>
          </span>
        </Alert>
      )}
      {closedName && (
        <Alert kind="success">
          <span className="flex items-start justify-between gap-2">
            <span data-testid="option-close-result">
              {t('close.done')} <Ltr className="font-medium">{closedName}</Ltr>
            </span>
            <button type="button" className="text-xs underline" onClick={() => setClosedName(null)}>
              {t('common:action.close')}
            </button>
          </span>
        </Alert>
      )}
      <DataTable
        screen={screen}
        testId={testId}
        exportName={exportName}
        rows={rows}
        columns={columns}
        rowKey={(r) => r.option.id}
        defaultSort={{ id: 'expiry', desc: false }}
        rowClassName={(r) => (r.state === 'OPEN' ? undefined : 'text-slate-600')}
        onRowDoubleClick={(r) => navigate(`/options/${r.option.id}`)}
        rowActions={(r) => [
          ...(r.state === 'OPEN'
            ? [
                {
                  id: 'close',
                  label: t('action.close'),
                  icon: <CircleX className="size-4 text-petrol-700" />,
                  onSelect: () => {
                    setClosedName(null);
                    setClosing(r);
                  },
                  testId: `option-close-${r.option.id}`,
                },
                {
                  id: 'updatePrice',
                  label: t('action.updatePrice'),
                  icon: <Tag className="size-4 text-petrol-700" />,
                  onSelect: () => {
                    setClosedName(null);
                    setPricing(r);
                  },
                  testId: `option-price-${r.option.id}`,
                },
              ]
            : []),
          { id: 'edit', label: t('action.edit'), icon: <Pencil className="size-4" />, onSelect: () => navigate(`/options/${r.option.id}`), testId: `option-edit-${r.option.id}`, primary: true },
          { id: 'delete', label: t('action.delete'), icon: <Trash2 className="size-4 text-loss" />, onSelect: () => void onDelete(r), testId: `option-delete-${r.option.id}`, destructive: true },
        ]}
      />
      {closing && (
        <CloseOptionDialog
          row={closing}
          accountName={data.accountMap.get(closing.option.accountId)?.name ?? ''}
          onClose={() => setClosing(null)}
          onDone={() => {
            setClosedName(closing.name);
            setClosing(null);
          }}
        />
      )}
      {pricing && <OptionPriceDialog row={pricing} onClose={() => setPricing(null)} onDone={() => setPricing(null)} />}
    </>
  );
}
