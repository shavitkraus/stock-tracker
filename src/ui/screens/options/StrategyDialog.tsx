// Create or edit a strategy (SPEC_ADDENDUM §D.4): name and notes. Used from the strategies screens
// and from the option form ("New strategy").
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { OptionStrategy } from '../../../domain/types';
import { createStrategy, updateStrategy } from '../../../services/options';
import { useWrite } from '../../app/env';
import { Modal } from '../../components/Dialog';
import { Alert, Button, Field, Input, Textarea } from '../../components/ui';
import { describeError } from '../../errors';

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
  const { run, error, busy } = useWrite();
  const [name, setName] = useState(strategy?.name ?? '');
  const [notes, setNotes] = useState(strategy?.notes ?? '');
  const [localError, setLocalError] = useState<string | null>(null);
  const described = error ? describeError(error, t) : null;

  async function save() {
    if (!name.trim()) {
      setLocalError(t('common:error.required'));
      return;
    }
    setLocalError(null);
    const draft = { name: name.trim(), notes: notes.trim() || null };
    const id = await run(async (env) => {
      if (strategy) {
        await updateStrategy(env, strategy.id, draft);
        return strategy.id;
      }
      return createStrategy(env, draft);
    });
    if (id !== undefined) onSaved(id);
  }

  return (
    <Modal
      open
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
        <Field label={t('strategies.fields.name')} error={localError ?? described?.fields.name}>
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} autoFocus data-testid="strategy-name" />}
        </Field>
        <Field label={t('strategies.fields.notes')} error={described?.fields.notes}>
          {(p) => <Textarea {...p} value={notes} onChange={(e) => setNotes(e.target.value)} data-testid="strategy-notes" />}
        </Field>
      </form>
    </Modal>
  );
}
