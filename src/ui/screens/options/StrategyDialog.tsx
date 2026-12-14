// Create or edit one of the owner's own strategies (SPEC_ADDENDUM §D.4): name, direction, short
// explanation, legs (action, quantity, note) and notes on executing it. Used from the strategies
// screens and from the option form ("New strategy").
import { Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import type { OptionStrategy, StrategyDirection, StrategyLeg } from '../../../domain/types';
import { ValidationError } from '../../../services/core';
import { createStrategy, updateStrategy } from '../../../services/options';
import { useWrite } from '../../app/env';
import { Modal } from '../../components/Dialog';
import { Alert, Button, Field, IconButton, Input, Select, Textarea, cx } from '../../components/ui';
import { describeError } from '../../errors';
import { BIAS_STYLE, useCatalogText } from './catalogText';
import { legQuantity } from './strategyList';

interface LegForm {
  /** Stable React key: legs have no id of their own. */
  key: number;
  side: StrategyLeg['side'];
  type: StrategyLeg['type'];
  quantity: string;
  note: string;
}

export function StrategyDialog({
  strategy,
  onClose,
  onSaved,
}: {
  /** Null to create. */
  strategy: OptionStrategy | null;
  onClose: () => void;
  onSaved: (id: number) => void;
}) {
  const { t } = useTranslation('options');
  const text = useCatalogText();
  const { run, error, busy } = useWrite();
  const [name, setName] = useState(strategy?.name ?? '');
  const [direction, setDirection] = useState<StrategyDirection | null>(strategy?.direction ?? null);
  const [summary, setSummary] = useState(strategy?.summary ?? '');
  const [notes, setNotes] = useState(strategy?.notes ?? '');
  const [legs, setLegs] = useState<LegForm[]>(() =>
    (strategy?.legs ?? []).map((l, i) => ({ key: i, side: l.side, type: l.type, quantity: String(l.quantity), note: l.note ?? '' })),
  );
  const [nextKey, setNextKey] = useState(legs.length);
  /** Local checks are shown from the first attempt to save. */
  const [tried, setTried] = useState(false);
  const described = error ? describeError(error, t) : null;
  // The name belongs to a built-in strategy (maybe hidden): offer a link to it.
  const builtInIssue = error instanceof ValidationError ? error.issues.find((i) => i.code === 'duplicate_builtin') : undefined;
  const builtInId = typeof builtInIssue?.params?.id === 'number' ? builtInIssue.params.id : null;

  const setLeg = (key: number, p: Partial<LegForm>) => setLegs((prev) => prev.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const addLeg = () => {
    setLegs((prev) => [...prev, { key: nextKey, side: 'BUY', type: 'CALL', quantity: '1', note: '' }]);
    setNextKey((k) => k + 1);
  };

  async function save() {
    setTried(true);
    const quantities = legs.map((l) => legQuantity(l.quantity));
    if (!name.trim() || quantities.includes(null)) return;
    const draft = {
      name: name.trim(),
      notes: notes.trim() || null,
      direction,
      summary: summary.trim() || null,
      legs: legs.map((l, i) => ({ side: l.side, type: l.type, quantity: quantities[i]!, note: l.note.trim() || null })),
    };
    const id = await run(async (env) => {
      if (strategy) {
        await updateStrategy(env, strategy.id, draft);
        return strategy.id;
      }
      return createStrategy(env, draft);
    });
    if (id !== undefined) onSaved(id);
  }

  const directions: (StrategyDirection | null)[] = ['BULLISH', 'BEARISH', null];

  return (
    <Modal
      open
      wide="medium"
      onOpenChange={(open) => !open && !busy && onClose()}
      title={strategy ? t('strategies.editTitle') : t('strategies.newTitle')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common:action.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy} data-testid="strategy-save">
            {t('common:action.save')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          // React events bubble through portals: keep a host form (the option form) out of it.
          e.stopPropagation();
          void save();
        }}
      >
        {described && !described.fields.name && <Alert>{described.message}</Alert>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
          <Field label={t('strategies.fields.name')} error={tried && !name.trim() ? t('common:error.required') : described?.fields.name}>
            {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoFocus data-testid="strategy-name" />}
          </Field>
          <fieldset className="min-w-0">
            <legend className="mb-1 text-sm font-medium text-slate-700">{t('strategies.fields.direction')}</legend>
            <div className="flex gap-1">
              {directions.map((d) => {
                const Icon = d ? BIAS_STYLE[d].icon : null;
                const on = direction === d;
                return (
                  <label
                    key={d ?? 'NONE'}
                    className={cx(
                      'relative inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-sm font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-petrol',
                      on ? (d ? BIAS_STYLE[d].chip : 'border-slate-400 bg-slate-100 text-slate-800') : 'border-line bg-white text-slate-600 hover:bg-mist',
                    )}
                  >
                    <input
                      type="radio"
                      name="strategy-direction"
                      className="sr-only"
                      checked={on}
                      onChange={() => setDirection(d)}
                      data-testid={`strategy-direction-${d ?? 'NONE'}`}
                    />
                    {Icon && <Icon className="size-4" aria-hidden="true" />}
                    {d ? text.bias(d) : t('strategies.fields.directionNone')}
                  </label>
                );
              })}
            </div>
          </fieldset>
        </div>
        {builtInId !== null && (
          <Link to={`/options/strategies/${builtInId}`} className="text-sm text-petrol-700 underline" onClick={onClose} data-testid="strategy-builtin-link">
            {t('strategies.list.builtInLink')}
          </Link>
        )}
        <Field label={t('strategies.fields.summary')} error={described?.fields.summary}>
          {(p) => <Textarea {...p} value={summary} onChange={(e) => setSummary(e.target.value)} data-testid="strategy-summary" />}
        </Field>

        <section className="flex flex-col gap-2 rounded-md border border-line bg-mist/50 p-3" aria-labelledby="strategy-legs-title">
          <div className="flex items-center justify-between gap-2">
            <h3 id="strategy-legs-title" className="text-sm font-semibold text-slate-800">
              {t('strategies.detail.legs')}
            </h3>
            <Button size="sm" onClick={addLeg} data-testid="strategy-leg-add">
              <Plus className="size-4" />
              {t('strategies.legs.add')}
            </Button>
          </div>
          {legs.length === 0 && <p className="text-sm text-slate-600">{t('strategies.legs.empty')}</p>}
          <ol className="flex flex-col gap-2">
            {legs.map((l, i) => {
              const bad = tried && legQuantity(l.quantity) === null;
              const n = i + 1;
              return (
                <li key={l.key} className="flex flex-wrap items-start gap-2" data-testid={`strategy-leg-${i}`}>
                  <Input
                    className="w-16! shrink-0"
                    inputMode="numeric"
                    dir="ltr"
                    value={l.quantity}
                    onChange={(e) => setLeg(l.key, { quantity: e.target.value })}
                    aria-label={t('strategies.legs.quantityAria', { n })}
                    aria-invalid={bad}
                    data-testid={`strategy-leg-quantity-${i}`}
                  />
                  <Select
                    className="w-36! shrink-0"
                    value={`${l.side}_${l.type}`}
                    onChange={(e) => {
                      const [side, type] = e.target.value.split('_') as [LegForm['side'], LegForm['type']];
                      setLeg(l.key, { side, type });
                    }}
                    aria-label={t('strategies.legs.actionAria', { n })}
                    data-testid={`strategy-leg-action-${i}`}
                  >
                    {(['CALL', 'PUT'] as const).flatMap((type) =>
                      (['BUY', 'SELL'] as const).map((side) => (
                        <option key={`${side}_${type}`} value={`${side}_${type}`}>
                          {`${t(`side.${side}`)} ${t(`type.${type}`)}`}
                        </option>
                      )),
                    )}
                  </Select>
                  <Input
                    className="w-auto! min-w-40 flex-1"
                    value={l.note}
                    placeholder={t('strategies.legs.note')}
                    onChange={(e) => setLeg(l.key, { note: e.target.value })}
                    aria-label={t('strategies.legs.noteAria', { n })}
                    data-testid={`strategy-leg-note-${i}`}
                  />
                  <IconButton
                    label={t('strategies.legs.removeAria', { n })}
                    className="min-h-11!"
                    onClick={() => setLegs((prev) => prev.filter((x) => x.key !== l.key))}
                    data-testid={`strategy-leg-remove-${i}`}
                  >
                    <Trash2 className="size-4 text-loss" />
                  </IconButton>
                  {bad && (
                    <p role="alert" className="w-full text-xs text-loss">
                      {t('strategies.legs.quantityError')}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
        </section>

        <Field label={t('strategies.fields.execution')} error={described?.fields.notes}>
          {(p) => <Textarea {...p} value={notes} onChange={(e) => setNotes(e.target.value)} data-testid="strategy-notes" />}
        </Field>
      </form>
    </Modal>
  );
}
