// Account Management (ניהול חשבונות, spec §9.9).
import { Pencil, Plus, RefreshCcw, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { roundMoney, type Decimal } from '../../../domain/money';
import type { Currency } from '../../../domain/types';
import { accountDeleteImpact, deleteAccount } from '../../../services/accounts';
import { useAppData, useEnv, useWrite } from '../../app/env';
import { useUi } from '../../app/uiStore';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { AccountChip, ColorDot, Money, YesNo } from '../../components/display';
import { Alert, Button, Ltr, ScreenHeader } from '../../components/ui';
import { describeError } from '../../errors';
import { formatMoney } from '../../format';
import { buildAccountRows, type AccountListRow } from './accountRows';
import { AccountUpdateDialog } from './AccountUpdateDialog';

const NONE = '—';
const MONEY_FMT = '#,##0.00';

/** Money as a plain number rounded like the engine (2 dp); "no value" (no rate) stays empty. */
const moneyCell = (v: Decimal | null) => (v === null ? null : roundMoney(v).toNumber());

export function AccountsScreen() {
  const { t } = useTranslation('accounts');
  const data = useAppData();
  const env = useEnv();
  const navigate = useNavigate();
  const setAccountFilter = useUi((s) => s.setAccountFilter);
  const confirm = useConfirm();
  const { run, error } = useWrite();
  const [updating, setUpdating] = useState<AccountListRow | null>(null);
  const [notice, setNotice] = useState<{ done: boolean; negative: Partial<Record<Currency, number>> } | null>(null);

  const rows = useMemo(() => (data ? buildAccountRows(data) : []), [data]);

  const columns = useMemo<Column<AccountListRow>[]>(
    () => [
      {
        id: 'name',
        header: t('col.name'),
        cell: (r) => (
          <span className="font-medium">
            <AccountChip account={r.account} />
          </span>
        ),
        sortValue: (r) => r.account.name,
      },
      {
        id: 'color',
        header: t('col.color'),
        compact: 'hide',
        cell: (r) => <ColorDot color={r.account.color} title={r.account.color} />,
        sortValue: (r) => r.account.color.toLowerCase(),
        noExport: true,
        align: 'center',
      },
      {
        id: 'tradingPlatform',
        header: t('col.tradingPlatform'),
        cell: (r) => r.account.tradingPlatform ?? '',
        wrap: true,
        sortValue: (r) => r.account.tradingPlatform,
      },
      {
        id: 'accountNumber',
        header: t('col.accountNumber'),
        compact: 'hide',
        cell: (r) => <Ltr>{r.account.accountNumber ?? ''}</Ltr>,
        sortValue: (r) => r.account.accountNumber,
        exportValue: (r) => r.account.accountNumber,
      },
      {
        id: 'userNumber',
        header: t('col.userNumber'),
        compact: 'hide',
        cell: (r) => <Ltr>{r.account.userNumber ?? ''}</Ltr>,
        sortValue: (r) => r.account.userNumber,
        exportValue: (r) => r.account.userNumber,
      },
      {
        id: 'active',
        header: t('col.active'),
        compact: 'hide',
        cell: (r) => <YesNo value={r.account.isActive} />,
        sortValue: (r) => (r.account.isActive ? 1 : 0),
        exportValue: (r) => (r.account.isActive ? t('common:common.yes') : t('common:common.no')),
        align: 'center',
      },
      {
        id: 'cashIls',
        header: t('col.cashIls'),
        cell: (r) => <Money value={r.cash.ILS} currency="ILS" />,
        sortValue: (r) => r.cash.ILS.toNumber(),
        exportValue: (r) => moneyCell(r.cash.ILS),
        exportFormat: MONEY_FMT,
        align: 'end',
      },
      {
        id: 'cashUsd',
        header: t('col.cashUsd'),
        cell: (r) => <Money value={r.cash.USD} currency="USD" />,
        sortValue: (r) => r.cash.USD.toNumber(),
        exportValue: (r) => moneyCell(r.cash.USD),
        exportFormat: MONEY_FMT,
        align: 'end',
      },
      {
        id: 'totalUsd',
        header: t('col.totalUsd'),
        cell: (r) => (r.totalUsd === null ? NONE : <Money value={r.totalUsd} currency="USD" className="font-medium" />),
        sortValue: (r) => r.totalUsd?.toNumber(),
        exportValue: (r) => moneyCell(r.totalUsd),
        exportFormat: MONEY_FMT,
        align: 'end',
      },
      {
        id: 'holdingsValue',
        header: t('col.holdingsValue'),
        cell: (r) => (r.holdingsValueUsd === null ? NONE : <Money value={r.holdingsValueUsd} currency="USD" />),
        sortValue: (r) => r.holdingsValueUsd?.toNumber(),
        exportValue: (r) => moneyCell(r.holdingsValueUsd),
        exportFormat: MONEY_FMT,
        align: 'end',
      },
      {
        id: 'securitiesHeld',
        header: t('col.securitiesHeld'),
        compact: 'hide',
        cell: (r) => <span className="tabular-nums">{r.securitiesHeld}</span>,
        sortValue: (r) => r.securitiesHeld,
        exportFormat: '#,##0',
        align: 'end',
      },
      {
        id: 'notes',
        header: t('col.notes'),
        compact: 'hide',
        cell: (r) => r.account.notes ?? '',
        wrap: true,
        sortValue: (r) => r.account.notes,
      },
    ],
    [t],
  );

  if (!data) return <p>{t('common:common.loading')}</p>;

  async function remove(r: AccountListRow) {
    const impact = await accountDeleteImpact(env, r.account.id);
    const ok = await confirm({
      message: t('delete.message', { name: r.account.name, ...impact }),
      danger: true,
      confirmLabel: t('common:action.delete'),
    });
    if (!ok) return;
    const done = await run((e) => deleteAccount(e, r.account.id));
    // A deleted account must not stay selected in the global filter.
    if (done && useUi.getState().accountFilter === r.account.id) setAccountFilter('ALL');
  }

  function openPortfolio(r: AccountListRow) {
    setAccountFilter(r.account.id);
    navigate('/portfolio');
  }

  const negative = notice ? (Object.entries(notice.negative) as [Currency, number][]) : [];

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('title')}>
        <Button variant="primary" onClick={() => navigate('/accounts/new')} data-testid="account-add">
          <Plus className="size-4" />
          {t('add')}
        </Button>
      </ScreenHeader>
      {!data.rate && <Alert kind="warning">{t('hint.noRate')}</Alert>}
      {error !== null && <Alert>{describeError(error, t).message}</Alert>}
      {notice && (
        <Alert kind={negative.length ? 'warning' : 'success'}>
          <div>{t('update.done')}</div>
          {negative.map(([currency, amount]) => (
            <div key={currency}>{t('common:common.negativeCash', { currency: t(`common:currency.${currency}`), amount: formatMoney(amount, currency) })}</div>
          ))}
        </Alert>
      )}
      <p className="text-xs text-slate-500">{t('hint.doubleClick')}</p>
      <DataTable
        screen="accounts"
        testId="accounts-table"
        exportName="accounts"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.account.id}
        defaultSort={{ id: 'name', desc: false }}
        rowClassName={(r) => (r.account.isActive ? undefined : 'text-slate-500')}
        onRowDoubleClick={openPortfolio}
        rowActions={(r) => [
          {
            id: 'update',
            label: t('action.update'),
            icon: <RefreshCcw className="size-4" />,
            onSelect: () => {
              setNotice(null);
              setUpdating(r);
            },
            testId: `account-update-${r.account.id}`,
          },
          { id: 'edit', label: t('action.edit'), icon: <Pencil className="size-4" />, onSelect: () => navigate(`/accounts/${r.account.id}`), testId: `account-edit-${r.account.id}`, primary: true },
          { id: 'delete', label: t('action.delete'), icon: <Trash2 className="size-4" />, onSelect: () => void remove(r), testId: `account-delete-${r.account.id}`, destructive: true },
        ]}
      />
      {updating && (
        <AccountUpdateDialog
          account={updating.account}
          cash={updating.cash}
          onClose={() => setUpdating(null)}
          onDone={(negativeCash) => {
            setUpdating(null);
            setNotice({ done: true, negative: negativeCash });
          }}
        />
      )}
    </div>
  );
}
