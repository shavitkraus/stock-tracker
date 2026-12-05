// Strategies (SPEC_ADDENDUM §D.4): name, notes, how many options are linked and their total
// premium and realised P/L. Create, edit, delete (linked options stay and lose the link).
import { ArrowLeft, ArrowRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import type { OptionStrategy } from '../../../domain/types';
import { deleteStrategy } from '../../../services/options';
import { useAppData, useWrite } from '../../app/env';
import { useUi } from '../../app/uiStore';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { Money } from '../../components/display';
import { Alert, Button, IconButton, Ltr, ScreenHeader } from '../../components/ui';
import { describeError } from '../../errors';
import { strategyRows, type StrategyRow } from './optionRows';
import { PlMoney } from './PlMoney';
import { StrategyDialog } from './StrategyDialog';

const MONEY_FMT = '#,##0.00';

/** Asks for confirmation (stating what happens to the linked options), then deletes. */
export function useDeleteStrategy() {
  const { t } = useTranslation('options');
  const confirm = useConfirm();
  const write = useWrite();
  async function remove(strategy: OptionStrategy, linked: number): Promise<number | undefined> {
    const ok = await confirm({
      message: (
        <>
          <p>{t('strategies.delete.message')}</p>
          <p className="mt-1">
            <Ltr className="font-medium">{strategy.name}</Ltr>
          </p>
          <p className="mt-1">{linked > 0 ? t('strategies.delete.linked', { count: linked }) : t('strategies.delete.none')}</p>
          <p className="mt-1 text-slate-500">{t('common:confirm.irreversible')}</p>
        </>
      ),
      confirmLabel: t('common:action.delete'),
      danger: true,
    });
    if (!ok) return undefined;
    return write.run((env) => deleteStrategy(env, strategy.id));
  }
  return { remove, error: write.error, setError: write.setError };
}

export function StrategiesScreen() {
  const { t } = useTranslation('options');
  const data = useAppData();
  const navigate = useNavigate();
  const dir = useUi((s) => (s.language === 'he' ? 'rtl' : 'ltr'));
  const { remove, error, setError } = useDeleteStrategy();
  const [editing, setEditing] = useState<OptionStrategy | 'new' | null>(null);
  const [deleted, setDeleted] = useState<number | null>(null);
  const today = nowInJerusalem().date;

  const rows = useMemo(() => (data ? strategyRows(data.strategies, data.options, data.securityMap, today) : []), [data, today]);

  const columns = useMemo<Column<StrategyRow>[]>(
    () => [
      {
        id: 'name',
        header: t('strategies.col.name'),
        cell: (r) => (
          <Link to={`/options/strategies/${r.strategy.id}`} className="font-medium text-blue-700 hover:underline" data-testid={`strategy-link-${r.strategy.id}`}>
            <Ltr>{r.strategy.name}</Ltr>
          </Link>
        ),
        sortValue: (r) => r.strategy.name,
      },
      { id: 'options', header: t('strategies.col.options'), cell: (r) => r.optionCount, sortValue: (r) => r.optionCount, align: 'end' },
      { id: 'open', header: t('strategies.col.open'), cell: (r) => r.openCount, sortValue: (r) => r.openCount, align: 'end' },
      {
        id: 'premium',
        header: t('strategies.col.premium'),
        cell: (r) => <Money value={r.totals.premium} currency="USD" />,
        sortValue: (r) => r.totals.premium.toNumber(),
        exportFormat: MONEY_FMT,
        align: 'end',
      },
      {
        id: 'pl',
        header: t('strategies.col.pl'),
        cell: (r) => (r.totals.closedCount > 0 ? <PlMoney value={r.totals.realisedPl} /> : null),
        sortValue: (r) => (r.totals.closedCount > 0 ? r.totals.realisedPl.toNumber() : null),
        exportFormat: MONEY_FMT,
        align: 'end',
      },
      {
        id: 'notes',
        header: t('strategies.col.notes'),
        className: 'max-w-72 truncate',
        cell: (r) => <span title={r.strategy.notes ?? undefined}>{r.strategy.notes}</span>,
        sortValue: (r) => r.strategy.notes,
      },
    ],
    [t],
  );

  if (!data) return <p>{t('common:common.loading')}</p>;
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('strategies.title')}>
        <Button onClick={() => navigate('/options')} data-testid="strategies-back">
          <BackIcon className="size-4" />
          {t('strategies.back')}
        </Button>
        <Button
          variant="primary"
          onClick={() => {
            setDeleted(null);
            setEditing('new');
          }}
          data-testid="strategies-add"
        >
          <Plus className="size-4" />
          {t('strategies.add')}
        </Button>
      </ScreenHeader>
      <p className="text-xs text-slate-500">{t('strategies.allAccounts')}</p>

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
      {deleted !== null && (
        <Alert kind="success">
          <span className="flex items-start justify-between gap-2">
            <span data-testid="strategy-deleted">{deleted === 0 ? t('strategies.deletedNone') : t('strategies.deleted', { count: deleted })}</span>
            <button type="button" className="text-xs underline" onClick={() => setDeleted(null)}>
              {t('common:action.close')}
            </button>
          </span>
        </Alert>
      )}

      <DataTable
        screen="strategies"
        testId="strategies-table"
        exportName="strategies"
        rows={rows}
        columns={columns}
        rowKey={(r) => r.strategy.id}
        defaultSort={{ id: 'name', desc: false }}
        onRowDoubleClick={(r) => navigate(`/options/strategies/${r.strategy.id}`)}
        actions={(r) => (
          <span className="inline-flex">
            <IconButton
              label={t('action.edit')}
              onClick={() => {
                setDeleted(null);
                setEditing(r.strategy);
              }}
              data-testid={`strategy-edit-${r.strategy.id}`}
            >
              <Pencil className="size-4" />
            </IconButton>
            <IconButton
              label={t('action.delete')}
              onClick={() =>
                void remove(r.strategy, r.optionCount).then((n) => {
                  if (n !== undefined) setDeleted(n);
                })
              }
              data-testid={`strategy-delete-${r.strategy.id}`}
            >
              <Trash2 className="size-4 text-red-600" />
            </IconButton>
          </span>
        )}
      />

      {editing !== null && (
        <StrategyDialog strategy={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => setEditing(null)} />
      )}
    </div>
  );
}
