// Saved queries of the SQL console (spec §11.2): list, open, run, save the current query (new or
// over an existing one), rename and delete. Stored in saved_queries (audited, origin SQL_CONSOLE).
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Play, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createSavedQuery, deleteSavedQuery, listSavedQueries, updateSavedQuery, type SavedQuery } from '../../../../services/sqlConsole';
import { useEnv } from '../../../app/env';
import { Modal, useConfirm } from '../../../components/Dialog';
import { Alert, Button, Field, IconButton, Input } from '../../../components/ui';
import { describeError } from '../../../errors';

const NS = 'sqlConsole';
export const SAVED_KEY = ['sqlConsole', 'saved'] as const;

export function useSavedQueries() {
  const env = useEnv();
  return useQuery({ queryKey: SAVED_KEY, queryFn: () => listSavedQueries(env) });
}

type Dialog = { kind: 'save'; sql: string; current: SavedQuery | null } | { kind: 'rename'; query: SavedQuery } | null;

export function SavedQueries({
  currentId,
  onOpen,
  onRun,
  dialog,
  setDialog,
  onSaved,
}: {
  currentId: number | null;
  onOpen: (q: SavedQuery) => void;
  onRun: (q: SavedQuery) => void;
  dialog: Dialog;
  setDialog: (d: Dialog) => void;
  onSaved: (q: { id: number; name: string }) => void;
}) {
  const { t } = useTranslation(NS);
  const env = useEnv();
  const client = useQueryClient();
  const confirm = useConfirm();
  const saved = useSavedQueries();
  const [error, setError] = useState<string | null>(null);

  async function remove(q: SavedQuery) {
    const ok = await confirm({ message: t('saved.confirmDelete', { name: q.name }), confirmLabel: t('common:action.delete'), danger: true });
    if (!ok) return;
    setError(null);
    try {
      await deleteSavedQuery(env, q.id);
    } catch (err) {
      setError(describeError(err, t).message);
    }
    await client.invalidateQueries({ queryKey: SAVED_KEY });
  }

  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="sql-saved">
      {error && <Alert>{error}</Alert>}
      {saved.data?.length === 0 && <p className="text-sm text-slate-500">{t('saved.none')}</p>}
      <ul className="flex flex-col divide-y divide-slate-100">
        {saved.data?.map((q) => (
          <li key={q.id} className={`flex items-center gap-1 py-0.5 ${q.id === currentId ? 'bg-petrol-50' : ''}`}>
            <button
              type="button"
              className="min-h-9 min-w-0 flex-1 truncate rounded px-1 text-start text-sm hover:text-petrol-800 focus-visible:outline-2 focus-visible:outline-petrol"
              onClick={() => onOpen(q)}
              title={t('saved.open')}
            >
              <bdi>{q.name}</bdi>
            </button>
            <IconButton label={t('saved.run', { name: q.name })} onClick={() => onRun(q)}>
              <Play className="size-4" />
            </IconButton>
            <IconButton label={t('saved.rename', { name: q.name })} onClick={() => setDialog({ kind: 'rename', query: q })}>
              <Pencil className="size-4" />
            </IconButton>
            <IconButton label={t('saved.delete', { name: q.name })} onClick={() => void remove(q)}>
              <Trash2 className="size-4" />
            </IconButton>
          </li>
        ))}
      </ul>
      {dialog && (
        <SaveDialog
          key={dialog.kind === 'rename' ? `r${dialog.query.id}` : 's'}
          dialog={dialog}
          onClose={() => setDialog(null)}
          onSaved={async (q) => {
            await client.invalidateQueries({ queryKey: SAVED_KEY });
            setDialog(null);
            onSaved(q);
          }}
        />
      )}
    </div>
  );
}

function SaveDialog({
  dialog,
  onClose,
  onSaved,
}: {
  dialog: NonNullable<Dialog>;
  onClose: () => void;
  onSaved: (q: { id: number; name: string }) => Promise<void>;
}) {
  const { t } = useTranslation(NS);
  const env = useEnv();
  const initial = dialog.kind === 'rename' ? dialog.query.name : (dialog.current?.name ?? '');
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function save(asNew: boolean) {
    setBusy(true);
    setError(undefined);
    try {
      if (dialog.kind === 'rename') {
        await updateSavedQuery(env, dialog.query.id, { name, sql: dialog.query.sql });
        await onSaved({ id: dialog.query.id, name: name.trim() });
      } else if (!asNew && dialog.current) {
        await updateSavedQuery(env, dialog.current.id, { name, sql: dialog.sql });
        await onSaved({ id: dialog.current.id, name: name.trim() });
      } else {
        const id = await createSavedQuery(env, { name, sql: dialog.sql });
        await onSaved({ id, name: name.trim() });
      }
    } catch (err) {
      const d = describeError(err, t);
      setError(d.fields.name ?? d.fields.sql ?? d.message);
    } finally {
      setBusy(false);
    }
  }

  const replacing = dialog.kind === 'save' && dialog.current !== null;
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={dialog.kind === 'rename' ? t('saved.renameTitle') : t('saved.saveTitle')}
      footer={
        <>
          <Button onClick={onClose}>{t('common:action.cancel')}</Button>
          {replacing && (
            <Button disabled={busy} onClick={() => void save(true)} data-testid="saved-save-new">
              {t('saved.saveAsNew')}
            </Button>
          )}
          <Button variant="primary" disabled={busy} onClick={() => void save(false)} data-testid="saved-save">
            {replacing ? t('saved.saveOver') : t('common:action.save')}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save(false);
        }}
      >
        <Field label={t('saved.name')} error={error} hint={replacing ? t('saved.replaceHint') : undefined}>
          {(p) => <Input {...p} autoFocus value={name} onChange={(e) => setName(e.target.value)} data-testid="saved-name" />}
        </Field>
      </form>
    </Modal>
  );
}

export type { Dialog as SavedDialog };
