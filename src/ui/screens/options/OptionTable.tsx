// The options table shared by the Options screen and a strategy's screen (SPEC_ADDENDUM §D.3):
// every column of an option, totals in USD over all filtered rows, and the row actions Close,
// Edit and Delete (with confirmation).
import { AlertTriangle, CircleX, Pencil, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import type { Decimal } from '../../../domain/money';
import { deleteOption } from '../../../services/options';
import { useAppData, useWrite } from '../../app/env';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { AccountChip, Money, PriceDisplay, Quantity } from '../../components/display';
import { Alert, cx, IconButton, Ltr } from '../../components/ui';
import { describeError } from '../../errors';
import { formatDate, formatQuantity } from '../../format';
import { CloseOptionDialog } from './CloseOptionDialog';
import { displayState, optionTotals, type OptionRow } from './optionRows';
import { PlMoney } from './PlMoney';

const MONEY_FMT = '#,##0.00';
const PRICE_FMT = '#,##0.00####';
const QTY_FMT = '#,##0.######';

const num = (d: Decimal | null): number | null => (d === null ? null : d.toNumber());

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

  const totals = useMemo(() => optionTotals(rows), [rows]);

  const columns = useMemo<Column<OptionRow>[]>(() => {
    if (!data) return [];
    const account = (r: OptionRow) => data.accountMap.get(r.option.accountId);
    const stateText = (r: OptionRow) => t(`state.${displayState(r)}`);
    const cols: (Column<OptionRow> | false)[] = [
      {
        id: 'name',
        header: t('col.name'),
        cell: (r) => <Ltr className="font-medium">{r.name}</Ltr>,
        sortValue: (r) => r.name,
        footer: t('totalsLabel'),
        exportFooter: t('totalsLabel'),
      },
      {
        id: 'account',
        header: t('col.account'),
        cell: (r) => <AccountChip account={account(r)} />,
        sortValue: (r) => account(r)?.name,
      },
      {
        id: 'type',
        header: t('col.type'),
        cell: (r) => <Ltr>{t(`type.${r.option.optionType}`)}</Ltr>,
        sortValue: (r) => r.option.optionType,
        exportValue: (r) => t(`type.${r.option.optionType}`),
      },
      {
        id: 'side',
        header: t('col.side'),
        cell: (r) => t(`side.${r.option.side}`),
        sortValue: (r) => t(`side.${r.option.side}`),
      },
      {
        id: 'quantity',
        header: t('col.quantity'),
        // Signed: the minus of a written option shows to the left of the number (LTR).
        cell: (r) => <Quantity value={r.option.quantity} />,
        sortValue: (r) => r.option.quantity,
        exportFormat: QTY_FMT,
        align: 'end',
      },
      {
        id: 'openDate',
        header: t('col.openDate'),
        cell: (r) => (
          <Ltr className="tabular-nums">
            {formatDate(r.option.openDate)}
            {r.option.openTime && <span className="ms-1 text-xs text-slate-500">{r.option.openTime}</span>}
          </Ltr>
        ),
        sortValue: (r) => `${r.option.openDate} ${r.option.openTime ?? ''}`,
        exportValue: (r) => ({ date: r.option.openDate }),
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
        id: 'delta',
        header: t('col.delta'),
        cell: (r) => <Ltr className="tabular-nums">{formatQuantity(r.option.delta)}</Ltr>,
        sortValue: (r) => r.option.delta,
        align: 'end',
      },
      {
        id: 'iv',
        header: t('col.iv'),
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
        cell: (r) =>
          r.strategy ? (
            <Link to={`/options/strategies/${r.strategy.id}`} className="text-blue-700 hover:underline" data-testid={`option-strategy-${r.option.id}`}>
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
        cell: (r) => <Ltr className="tabular-nums">{formatDate(r.option.closeDate)}</Ltr>,
        sortValue: (r) => r.option.closeDate,
      },
      {
        id: 'closePrice',
        header: t('col.closePrice'),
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
        className: 'max-w-64 truncate',
        cell: (r) => <span title={r.option.notes ?? undefined}>{r.option.notes}</span>,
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
        actions={(r) => (
          <span className="inline-flex">
            {r.state === 'OPEN' && (
              <IconButton
                label={t('action.close')}
                onClick={() => {
                  setClosedName(null);
                  setClosing(r);
                }}
                data-testid={`option-close-${r.option.id}`}
              >
                <CircleX className="size-4 text-blue-700" />
              </IconButton>
            )}
            <IconButton label={t('action.edit')} onClick={() => navigate(`/options/${r.option.id}`)} data-testid={`option-edit-${r.option.id}`}>
              <Pencil className="size-4" />
            </IconButton>
            <IconButton label={t('action.delete')} onClick={() => void onDelete(r)} data-testid={`option-delete-${r.option.id}`}>
              <Trash2 className="size-4 text-red-600" />
            </IconButton>
          </span>
        )}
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
    </>
  );
}
