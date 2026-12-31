// The options table shared by the Options screen and a strategy's screen (SPEC_ADDENDUM §D.3):
// every column of an option, totals in USD over all filtered rows, and the row actions Close,
// Update price (manual, SPEC_ADDENDUM §D.7), Edit and Delete (with confirmation). Broker-style columns:
// position, last price, change %, cost basis, market value, average price, daily and unrealised P/L.
// The order is the broker's (owner, 2026-12-14): position, last, change %, cost basis, market value,
// average price, daily and unrealised P/L; the cash effect stands before the P/L. Colour only where the
// sign is good or bad (position, cash, P/L): the cost and the value of a sold option are negative, not a loss.
// Kept to the window's width (owner, 2026-12-14): small type, the state as a coloured dot, side and
// type in one column, and only the columns that say something about the rows shown (prices of open
// options, closing figures of closed ones); the rest are in the column chooser.
import { CircleX, Pencil, Tag, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import type { Decimal } from '../../../domain/money';
import { deleteOption } from '../../../services/options';
import { useAppData, useWrite } from '../../app/env';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { AccountChip, DateTimeCell, Money, Pct, PriceDisplay, Quantity } from '../../components/display';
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

const STATE_DOT: Record<ReturnType<typeof displayState>, string> = {
  OPEN: 'bg-emerald-500',
  OPEN_PAST_EXPIRY: 'bg-red-600',
  CLOSED: 'bg-slate-400',
  EXPIRED: 'bg-amber-500',
};

/** The state as a coloured dot; the word is in the tooltip and for screen readers. */
function StateDot({ state, label, testId }: { state: keyof typeof STATE_DOT; label: string; testId?: string }) {
  return (
    <span className="inline-flex items-center" title={label} data-testid={testId}>
      <span className={cx('size-2.5 rounded-full', STATE_DOT[state])} aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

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

  // Defaults follow the rows: without closed rows the closing columns are empty, and the other way round.
  const anyClosed = rows.some((r) => r.state !== 'OPEN');
  const anyOpen = rows.length === 0 || rows.some((r) => r.state === 'OPEN');

  const columns = useMemo<Column<OptionRow>[]>(() => {
    if (!data) return [];
    const account = (r: OptionRow) => data.accountMap.get(r.option.accountId);
    const stateText = (r: OptionRow) => t(`state.${displayState(r)}`);
    const actionText = (r: OptionRow) => `${t(`side.${r.option.side}`)} ${t(`type.${r.option.optionType}`)}`;
    const cols: (Column<OptionRow> | false)[] = [
      {
        id: 'name',
        header: t('col.name'),
        // Broker-style name, the underlying's name below in small type.
        cell: (r) => (
          <span className="flex items-start gap-2">
            <span className="pt-0.5">
              <StateDot
                state={displayState(r)}
                label={displayState(r) === 'OPEN_PAST_EXPIRY' ? t('pastExpiryOpen') : stateText(r)}
                testId={displayState(r) === 'OPEN_PAST_EXPIRY' ? `option-past-expiry-${r.option.id}` : undefined}
              />
            </span>
            <span className="flex flex-col leading-tight">
              <Ltr className="font-semibold">{r.brokerName}</Ltr>
              {r.underlying && (
                // The option's link to its underlying security.
                <Link
                  to={`/securities/${r.underlying.id}`}
                  className="line-clamp-1 max-w-40 text-[11px] whitespace-normal text-petrol-700 underline underline-offset-2"
                  title={t('openUnderlying', { name: r.underlying.name })}
                  data-testid={`option-underlying-${r.option.id}`}
                >
                  <bdi>{r.underlying.name}</bdi>
                </Link>
              )}
            </span>
          </span>
        ),
        sortValue: (r) => r.brokerName,
        title: (r) => r.underlying?.name,
        footer: t('totalsLabel'),
        exportFooter: t('totalsLabel'),
      },
      { id: 'underlying', header: t('col.underlying'), cell: () => null, sortValue: (r) => r.underlying?.name, exportOnly: true },
      {
        id: 'quantity',
        header: t('col.quantity'),
        hideBelow: 500,
        // Signed: + bought, − sold; the minus shows to the left of the number (LTR).
        cell: (r) => <Quantity value={r.option.quantity} position />,
        sortValue: (r) => r.option.quantity,
        exportFormat: QTY_FMT,
        align: 'end',
      },
      {
        id: 'last',
        header: t('col.last'),
        hideBelow: 500,
        defaultHidden: !anyOpen,
        cell: (r) => (r.lastPrice === null ? DASH : <PriceDisplay price={r.lastPrice} unit="USD" />),
        sortValue: (r) => r.lastPrice,
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      // The last price split in two, per share (owner, 2026-12-31).
      {
        id: 'intrinsic',
        header: t('col.intrinsic'),
        hideBelow: 1100,
        defaultHidden: !anyOpen,
        cell: (r) => (r.intrinsic === null ? DASH : <PriceDisplay price={r.intrinsic} unit="USD" />),
        sortValue: (r) => num(r.intrinsic),
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      {
        id: 'extrinsic',
        header: t('col.extrinsic'),
        hideBelow: 1100,
        defaultHidden: !anyOpen,
        cell: (r) => (r.extrinsic === null ? DASH : <PriceDisplay price={r.extrinsic} unit="USD" />),
        sortValue: (r) => num(r.extrinsic),
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      {
        id: 'changePct',
        header: t('col.changePct'),
        // This and the daily P/L give their place to the intrinsic and extrinsic prices when there is no room.
        hideBelow: 1300,
        defaultHidden: !anyOpen,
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
        hideBelow: 500,
        cell: (r) => <Money value={r.total} currency="USD" neutral />,
        sortValue: (r) => r.total.toNumber(),
        exportFormat: MONEY_FMT,
        footer: <Money value={totals.premium} currency="USD" neutral />,
        exportFooter: totals.premium.toNumber(),
        align: 'end',
      },
      {
        id: 'marketValue',
        header: t('col.marketValue'),
        hideBelow: 900,
        defaultHidden: !anyOpen,
        cell: (r) => (r.marketValue === null ? DASH : <Money value={r.marketValue} currency="USD" neutral />),
        sortValue: (r) => num(r.marketValue),
        exportFormat: MONEY_FMT,
        footer: totals.marketValue === null ? null : <Money value={totals.marketValue} currency="USD" neutral />,
        exportFooter: num(totals.marketValue),
        align: 'end',
      },
      {
        id: 'openPrice',
        header: t('col.openPrice'),
        hideBelow: 900,
        cell: (r) => <PriceDisplay price={r.option.openPrice} unit="USD" />,
        sortValue: (r) => r.option.openPrice,
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      {
        // Received (+) or paid (−) so far, commissions included; the opposite sign of the cost.
        id: 'cash',
        header: t('col.cash'),
        hideBelow: 700,
        cell: (r) => <PlMoney value={r.cash} />,
        sortValue: (r) => r.cash.toNumber(),
        exportFormat: MONEY_FMT,
        footer: <PlMoney value={totals.cash} className="font-semibold" />,
        exportFooter: totals.cash.toNumber(),
        align: 'end',
      },
      {
        id: 'dailyPl',
        header: t('col.dailyPl'),
        hideBelow: 1300,
        defaultHidden: !anyOpen,
        cell: (r) => (r.dailyPl === null ? DASH : <PlMoney value={r.dailyPl} />),
        sortValue: (r) => num(r.dailyPl),
        exportFormat: MONEY_FMT,
        footer: totals.dailyPl === null ? null : <PlMoney value={totals.dailyPl} className="font-semibold" />,
        exportFooter: num(totals.dailyPl),
        align: 'end',
      },
      {
        // One P/L on screen: unrealised while open, realised once closed. The export keeps two columns,
        // and the footer two sums: the realised one is net of commissions, the other is not.
        id: 'profit',
        header: t('col.profit'),
        noExport: true,
        cell: (r) => {
          const v = r.state === 'OPEN' ? r.unrealisedPl : r.realisedPl;
          return v === null ? DASH : (
            <span title={t(r.state === 'OPEN' ? 'col.unrealisedPl' : 'col.pl')}>
              <PlMoney value={v} />
            </span>
          );
        },
        sortValue: (r) => num(r.state === 'OPEN' ? r.unrealisedPl : r.realisedPl),
        footer: (
          <span className="inline-flex flex-col items-end leading-tight">
            {totals.unrealisedPl !== null && (
              <span title={t('col.unrealisedPl')}>
                {totals.closedCount > 0 && <span className="text-[11px] font-normal text-slate-500">{t('unrealisedShort')} </span>}
                <PlMoney value={totals.unrealisedPl} className="font-semibold" />
              </span>
            )}
            {totals.closedCount > 0 && (
              <span title={t('col.pl')}>
                {totals.unrealisedPl !== null && <span className="text-[11px] font-normal text-slate-500">{t('realisedShort')} </span>}
                <PlMoney value={totals.realisedPl} className="font-semibold" />
              </span>
            )}
          </span>
        ),
        align: 'end',
      },
      {
        id: 'unrealisedPl',
        header: t('col.unrealisedPl'),
        exportOnly: true,
        cell: () => null,
        sortValue: (r) => num(r.unrealisedPl),
        exportFormat: MONEY_FMT,
        exportFooter: num(totals.unrealisedPl),
        align: 'end',
      },
      {
        id: 'account',
        header: t('col.account'),
        hideBelow: 900,
        cell: (r) => <AccountChip account={account(r)} />,
        sortValue: (r) => account(r)?.name,
      },
      {
        id: 'action',
        header: t('col.action'),
        // The position's sign and the name (Call / Put) say the same when there is no room.
        hideBelow: 1400,
        cell: actionText,
        sortValue: actionText,
      },
      {
        id: 'openDate',
        header: t('col.openDate'),
        defaultHidden: true,
        cell: (r) => <DateTimeCell date={r.option.openDate} time={r.option.openTime} />,
        sortValue: (r) => `${r.option.openDate} ${r.option.openTime ?? ''}`,
        exportValue: (r) => ({ date: r.option.openDate }),
      },
      {
        id: 'prevPrice',
        header: t('col.prevPrice'),
        defaultHidden: true,
        cell: (r) => (r.state === 'OPEN' ? <PriceDisplay price={r.option.prevPrice} unit="USD" /> : null),
        sortValue: (r) => (r.state === 'OPEN' ? (r.option.prevPrice ?? null) : null),
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      {
        id: 'lastPriceAt',
        header: t('col.lastPriceAt'),
        defaultHidden: true,
        cell: (r) => (r.lastPrice === null ? null : <DateTimeCell iso={r.option.lastPriceAt} />),
        sortValue: (r) => (r.lastPrice === null ? null : (r.option.lastPriceAt ?? null)),
      },
      {
        id: 'delta',
        header: t('col.delta'),
        defaultHidden: true,
        cell: (r) => <Ltr className="tabular-nums">{formatQuantity(r.option.delta)}</Ltr>,
        sortValue: (r) => r.option.delta,
        align: 'end',
      },
      {
        id: 'iv',
        header: t('col.iv'),
        defaultHidden: true,
        // The value is a percentage (45 = 45 %); the export keeps the number, the header says "%".
        cell: (r) => <Ltr className="tabular-nums">{`${formatQuantity(r.option.iv)}%`}</Ltr>,
        sortValue: (r) => r.option.iv,
        align: 'end',
      },
      {
        id: 'expiry',
        header: t('col.expiry'),
        hideBelow: 500,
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
      // On screen the state is the dot beside the name.
      { id: 'state', header: t('col.state'), cell: () => null, sortValue: stateText, exportOnly: true },
      {
        id: 'closeDate',
        header: t('col.closeDate'),
        compact: 'hide',
        defaultHidden: !anyClosed,
        cell: (r) => <Ltr className="tabular-nums">{formatDate(r.option.closeDate)}</Ltr>,
        sortValue: (r) => r.option.closeDate,
      },
      {
        id: 'closePrice',
        header: t('col.closePrice'),
        compact: 'hide',
        defaultHidden: !anyClosed,
        cell: (r) => <PriceDisplay price={r.option.closePrice} unit="USD" />,
        sortValue: (r) => r.option.closePrice,
        exportFormat: PRICE_FMT,
        align: 'end',
      },
      {
        id: 'pl',
        header: t('col.pl'),
        exportOnly: true,
        cell: () => null,
        sortValue: (r) => num(r.realisedPl),
        exportFormat: MONEY_FMT,
        exportFooter: totals.closedCount > 0 ? totals.realisedPl.toNumber() : null,
        align: 'end',
      },
      {
        // Export only (owner, 2026-12-14).
        id: 'commissions',
        header: t('col.commissions'),
        exportOnly: true,
        cell: () => null,
        sortValue: (r) => r.commissions.toNumber(),
        exportFormat: MONEY_FMT,
        exportFooter: totals.commissions.toNumber(),
        align: 'end',
      },
      {
        id: 'notes',
        header: t('col.notes'),
        defaultHidden: true,
        wrap: true,
        cell: (r) => r.option.notes,
        sortValue: (r) => r.option.notes,
      },
    ];
    return cols.filter((c): c is Column<OptionRow> => c !== false);
  }, [data, t, totals, showStrategy, anyOpen, anyClosed]);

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
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600" aria-hidden="true">
        {(['OPEN', 'CLOSED', 'EXPIRED'] as const).map((x) => (
          <li key={x} className="inline-flex items-center gap-1.5">
            <span className={cx('size-2.5 rounded-full', STATE_DOT[x])} />
            {t(`state.${x}`)}
          </li>
        ))}
      </ul>
      <DataTable
        dense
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
