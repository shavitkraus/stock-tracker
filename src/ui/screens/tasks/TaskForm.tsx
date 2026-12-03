// Add / Edit task (spec §9.7): security, optional account, due date, description.
// `?security=<id>&account=<id>` prefills — tasks are created from a holding, a security or the
// watchlist.
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import type { Task } from '../../../domain/types';
import type { AppData } from '../../../services/appData';
import { createTask, updateTask, type TaskDraft } from '../../../services/tasks';
import { useAppData, useWrite } from '../../app/env';
import { useGoBack } from '../../app/navigation';
import { SecurityPicker } from '../../components/SecurityPicker';
import { Alert, Button, Card, Field, Input, ScreenHeader, Select, Textarea } from '../../components/ui';
import { describeError } from '../../errors';
import { parseTaskPrefill, rememberSavedTask } from './taskList';

export function TaskForm() {
  const { t } = useTranslation('tasks');
  const { id } = useParams();
  const [params] = useSearchParams();
  const data = useAppData();
  if (!data) return <p>{t('common:common.loading')}</p>;
  const taskId = id === undefined ? null : Number(id);
  const task = taskId === null ? null : data.tasks.find((k) => k.id === taskId);
  if (taskId !== null && !task) {
    return (
      <div className="mx-auto max-w-xl">
        <ScreenHeader title={t('editTitle')} />
        <Alert>{t('common:error.notFound')}</Alert>
      </div>
    );
  }
  const prefill = parseTaskPrefill(params);
  const initial = task
    ? { securityId: task.securityId, accountId: task.accountId }
    : {
        securityId: prefill.securityId !== null && data.securityMap.has(prefill.securityId) ? prefill.securityId : null,
        accountId: prefill.accountId !== null && data.accountMap.has(prefill.accountId) ? prefill.accountId : null,
      };
  // Keyed so that switching between tasks (or prefills) resets the form.
  return <TaskFormBody key={taskId ?? `new-${params.toString()}`} data={data} task={task ?? null} initial={initial} />;
}

function TaskFormBody({
  data,
  task,
  initial,
}: {
  data: AppData;
  task: Task | null;
  initial: { securityId: number | null; accountId: number | null };
}) {
  const { t } = useTranslation('tasks');
  const goBack = useGoBack('/tasks');
  const { run, error, busy } = useWrite();
  const [draft, setDraft] = useState({
    securityId: initial.securityId,
    accountId: initial.accountId,
    dueDate: task?.dueDate ?? nowInJerusalem().date,
    description: task?.description ?? '',
  });
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  const set = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) => setDraft((d) => ({ ...d, [key]: value }));

  // Active accounts, plus the task's own (or the prefilled one) when inactive; inactive last.
  const accounts = useMemo(() => {
    const list = data.accounts.filter((a) => a.isActive || a.id === initial.accountId);
    return [...list.filter((a) => a.isActive), ...list.filter((a) => !a.isActive)];
  }, [data.accounts, initial.accountId]);

  const names = {
    account: (id: number) => data.accountMap.get(id)?.name,
    security: (id: number) => data.securityMap.get(id)?.name,
  };
  const described = error ? describeError(error, t, names) : null;
  const fieldError = (name: string) => localErrors[name] ?? described?.fields[name];

  async function save() {
    const errors: Record<string, string> = {};
    if (draft.securityId === null) errors.securityId = t('common:error.required');
    if (!draft.dueDate) errors.dueDate = t('common:error.required');
    if (!draft.description.trim()) errors.description = t('common:error.required');
    setLocalErrors(errors);
    if (Object.keys(errors).length > 0) return;

    const payload: TaskDraft = {
      securityId: draft.securityId!,
      accountId: draft.accountId,
      dueDate: draft.dueDate,
      description: draft.description.trim(),
    };
    const savedId = await run(async (env) => {
      if (task) {
        await updateTask(env, task.id, payload);
        return task.id;
      }
      return createTask(env, payload);
    });
    if (savedId !== undefined) {
      rememberSavedTask(savedId);
      goBack();
    }
  }

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-3">
      <ScreenHeader title={task ? t('editTitle') : t('newTitle')} />
      <Card>
        <form
          className="flex flex-col gap-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {described?.message && <Alert>{described.message}</Alert>}
          {task && task.status !== 'OPEN' && <Alert kind="info">{t('hint.notOpen', { status: t(`status.${task.status}`) })}</Alert>}
          <Field label={t('fields.securityId')} error={fieldError('securityId')}>
            {(p) => (
              <SecurityPicker
                id={p.id}
                invalid={p['aria-invalid']}
                aria-describedby={p['aria-describedby']}
                securities={data.securities}
                value={draft.securityId}
                onChange={(v) => set('securityId', v)}
                autoFocus={!task && initial.securityId === null}
              />
            )}
          </Field>
          <Field label={t('fields.accountId')} error={fieldError('accountId')} hint={t('hint.account')}>
            {(p) => (
              <Select
                {...p}
                value={draft.accountId === null ? '' : String(draft.accountId)}
                onChange={(e) => set('accountId', e.target.value === '' ? null : Number(e.target.value))}
                data-testid="task-account"
              >
                <option value="">{t('common:common.none')}</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id} className={a.isActive ? undefined : 'text-slate-400'}>
                    {a.name}
                    {a.isActive ? '' : ` (${t('common:filter.inactive')})`}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('fields.dueDate')} error={fieldError('dueDate')}>
            {(p) => <Input {...p} type="date" className="sm:w-48" value={draft.dueDate} onChange={(e) => set('dueDate', e.target.value)} data-testid="task-due" />}
          </Field>
          <Field label={t('fields.description')} error={fieldError('description')}>
            {(p) => (
              <Textarea
                {...p}
                value={draft.description}
                onChange={(e) => set('description', e.target.value)}
                autoFocus={!task && initial.securityId !== null}
                data-testid="task-description"
              />
            )}
          </Field>
          <div className="flex justify-end gap-2">
            <Button onClick={goBack}>{t('common:action.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={busy} data-testid="task-save">
              {t('common:action.save')}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
