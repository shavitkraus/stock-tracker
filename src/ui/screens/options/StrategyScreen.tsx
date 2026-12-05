// One strategy (SPEC_ADDENDUM §D.4): its notes, its options (every account) with Close / Edit /
// Delete, and their total premium and realised P/L. Edit or delete the strategy itself.
import { ArrowLeft, ArrowRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { useAppData } from '../../app/env';
import { useUi } from '../../app/uiStore';
import { Money } from '../../components/display';
import { Alert, Button, Card, Ltr, ScreenHeader } from '../../components/ui';
import { describeError } from '../../errors';
import { OptionTable } from './OptionTable';
import { idParam, optionRow, optionTotals } from './optionRows';
import { PlMoney } from './PlMoney';
import { StrategyDialog } from './StrategyDialog';
import { useDeleteStrategy } from './StrategiesScreen';

export function StrategyScreen() {
  const { t } = useTranslation('options');
  const data = useAppData();
  const navigate = useNavigate();
  const { id } = useParams();
  const dir = useUi((s) => (s.language === 'he' ? 'rtl' : 'ltr'));
  const { remove, error, setError } = useDeleteStrategy();
  const [editing, setEditing] = useState(false);
  const today = nowInJerusalem().date;
  const strategyId = idParam(id);
  const strategy = strategyId !== null ? data?.strategyMap.get(strategyId) : undefined;

  const rows = useMemo(
    () =>
      data && strategy
        ? data.options.filter((o) => o.strategyId === strategy.id).map((o) => optionRow(o, data.securityMap, data.strategyMap, today))
        : [],
    [data, strategy, today],
  );
  const totals = useMemo(() => optionTotals(rows), [rows]);

  if (!data) return <p>{t('common:common.loading')}</p>;
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;
  const back = (
    <Button onClick={() => navigate('/options/strategies')} data-testid="strategy-back">
      <BackIcon className="size-4" />
      {t('strategies.title')}
    </Button>
  );
  if (!strategy) {
    return (
      <div className="flex flex-col gap-3">
        <ScreenHeader title={t('strategies.title')}>{back}</ScreenHeader>
        <Alert>{t('common:error.notFound')}</Alert>
      </div>
    );
  }

  const openCount = rows.filter((r) => r.state === 'OPEN').length;

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={<Ltr className="break-all">{strategy.name}</Ltr>}>
        {back}
        <Button onClick={() => setEditing(true)} data-testid="strategy-edit">
          <Pencil className="size-4" />
          {t('strategies.detail.edit')}
        </Button>
        <Button
          onClick={() =>
            void remove(strategy, rows.length).then((n) => {
              if (n !== undefined) navigate('/options/strategies', { replace: true });
            })
          }
          data-testid="strategy-delete"
        >
          <Trash2 className="size-4 text-red-600" />
          {t('strategies.detail.delete')}
        </Button>
        <Button variant="primary" onClick={() => navigate(`/options/new?strategy=${strategy.id}`)} data-testid="strategy-add-option">
          <Plus className="size-4" />
          {t('strategies.detail.addOption')}
        </Button>
      </ScreenHeader>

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

      <Card className="flex flex-col gap-2 p-3">
        {strategy.notes && <p className="text-sm whitespace-pre-line text-slate-700">{strategy.notes}</p>}
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm" data-testid="strategy-totals">
          <Figure label={t('strategies.detail.open')}>{openCount}</Figure>
          <Figure label={t('strategies.detail.premium')}>
            <Money value={totals.premium} currency="USD" className="font-semibold" />
          </Figure>
          <Figure label={t('strategies.detail.pl')}>
            {totals.closedCount > 0 ? <PlMoney value={totals.realisedPl} className="font-semibold" /> : '—'}
          </Figure>
        </div>
        <p className="text-xs text-slate-500">{t('strategies.allAccounts')}</p>
      </Card>

      <h2 className="text-base font-semibold">{t('strategies.detail.options')}</h2>
      <OptionTable rows={rows} screen="strategy-options" exportName="strategy-options" testId="strategy-options" showStrategy={false} />

      {editing && <StrategyDialog strategy={strategy} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
    </div>
  );
}

function Figure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col">
      <span className="text-xs text-slate-500">{label}</span>
      <span>{children}</span>
    </div>
  );
}
