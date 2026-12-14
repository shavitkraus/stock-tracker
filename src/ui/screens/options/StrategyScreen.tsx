// One strategy (SPEC_ADDENDUM §D.4): for a catalogue strategy, its bias and risk tags, summary,
// legs and payoff diagram; for the owner's own, its direction, explanation and legs. For every
// strategy, the notes (editable here), the "show in list" switch, its options (every account) with
// Close / Edit / Delete, and their total premium and realised P/L. The owner's own strategies can
// also be edited and deleted; catalogue ones cannot.
import { ArrowLeft, ArrowRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import type { OptionStrategy } from '../../../domain/types';
import { setStrategyVisible, updateStrategyNotes } from '../../../services/options';
import { useAppData, useWrite } from '../../app/env';
import { useUi } from '../../app/uiStore';
import { Money } from '../../components/display';
import { Alert, Button, Card, Checkbox, Field, Ltr, ScreenHeader, Textarea, cx } from '../../components/ui';
import { describeError } from '../../errors';
import { BIAS_STYLE, BiasIcon, useCatalogText } from './catalogText';
import { OptionTable } from './OptionTable';
import { idParam, optionRow, optionTotals } from './optionRows';
import { PlMoney } from './PlMoney';
import { CatalogAbout, OwnStrategyAbout } from './StrategyAbout';
import { StrategyDialog } from './StrategyDialog';
import { useDeleteStrategy } from './StrategiesScreen';
import { catalogEntryOf, strategyBias } from './strategyList';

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
  const entry = strategy ? catalogEntryOf(strategy) : null;
  const bias = strategy ? strategyBias(strategy) : null;
  const text = useCatalogText();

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
    <div className="flex min-w-0 flex-col gap-3">
      <ScreenHeader
        title={
          <span className={cx('inline-flex items-center gap-2', bias && BIAS_STYLE[bias].text)}>
            {bias && <BiasIcon bias={bias} label={text.bias(bias)} />}
            <Ltr className="break-all">{strategy.name}</Ltr>
          </span>
        }
      >
        {back}
        {!entry && (
          <>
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
              <Trash2 className="size-4 text-loss" />
              {t('strategies.detail.delete')}
            </Button>
          </>
        )}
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

      <Card className="min-w-0 p-3">
        <h2 className="sr-only">{t('strategies.detail.about')}</h2>
        {entry ? <CatalogAbout entry={entry} name={strategy.name} /> : <OwnStrategyAbout strategy={strategy} />}
      </Card>

      <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
        <NotesEditor key={strategy.id} strategy={strategy} label={entry ? t('strategies.detail.notes') : t('strategies.fields.execution')} />
        <Card className="flex flex-col gap-2 p-3">
          <VisibleToggle strategy={strategy} />
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm" data-testid="strategy-totals">
            <Figure label={t('strategies.detail.open')}>{openCount}</Figure>
            <Figure label={t('strategies.detail.premium')}>
              <Money value={totals.premium} currency="USD" neutral className="font-semibold" />
            </Figure>
            <Figure label={t('strategies.detail.pl')}>
              {totals.closedCount > 0 ? <PlMoney value={totals.realisedPl} className="font-semibold" /> : '—'}
            </Figure>
          </div>
          <p className="text-xs text-slate-500">{t('strategies.allAccounts')}</p>
        </Card>
      </div>

      <h2 className="text-base font-semibold">{t('strategies.detail.options')}</h2>
      <OptionTable rows={rows} screen="strategy-options" exportName="strategy-options" testId="strategy-options" showStrategy={false} />

      {editing && !entry && <StrategyDialog strategy={strategy} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
    </div>
  );
}

function NotesEditor({ strategy, label }: { strategy: OptionStrategy; label: string }) {
  const { t } = useTranslation('options');
  const { run, error, busy } = useWrite();
  const [notes, setNotes] = useState(strategy.notes ?? '');
  const [saved, setSaved] = useState(false);
  // Notes changed elsewhere (the edit dialog) show here, unless something unsaved was typed.
  const [stored, setStored] = useState(strategy.notes);
  if (strategy.notes !== stored) {
    setStored(strategy.notes);
    if ((notes.trim() || null) === stored) setNotes(strategy.notes ?? '');
  }
  const changed = (notes.trim() || null) !== strategy.notes;
  return (
    <Card className="flex flex-col gap-2 p-3">
      <form
        className="flex flex-col gap-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void run(async (env) => {
            await updateStrategyNotes(env, strategy.id, notes);
            return true;
          }).then((ok) => setSaved(ok === true));
        }}
      >
        <Field label={label}>
          {(p) => (
            <Textarea
              {...p}
              value={notes}
              placeholder={t('strategies.detail.notesPlaceholder')}
              onChange={(e) => {
                setNotes(e.target.value);
                setSaved(false);
              }}
              className="min-h-28"
              data-testid="strategy-notes-edit"
            />
          )}
        </Field>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {saved && !changed && (
            <span role="status" className="text-xs text-gain">
              {t('strategies.detail.notesSaved')}
            </span>
          )}
          <Button type="submit" variant="primary" disabled={busy || !changed} data-testid="strategy-notes-save">
            {t('strategies.detail.notesSave')}
          </Button>
        </div>
        {error !== null && (
          <Alert>
            {t('strategies.detail.notesFailed')}: {describeError(error, t).message}
          </Alert>
        )}
      </form>
    </Card>
  );
}

function VisibleToggle({ strategy }: { strategy: OptionStrategy }) {
  const { t } = useTranslation('options');
  const { run, error, busy } = useWrite();
  return (
    <div className="flex flex-col gap-1">
      <Checkbox
        label={t('strategies.detail.visible')}
        checked={strategy.visible}
        onChange={(e) => {
          // Not disabled while saving (that would drop keyboard focus); a click meanwhile is ignored.
          if (!busy) void run((env) => setStrategyVisible(env, strategy.id, e.target.checked));
        }}
        data-testid="strategy-visible"
      />
      {!strategy.visible && <p className="text-xs text-slate-600">{t('strategies.detail.hiddenNote')}</p>}
      {error !== null && (
        <Alert>
          {t('strategies.detail.visibleFailed')}: {describeError(error, t).message}
        </Alert>
      )}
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
