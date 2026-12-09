// Tasks (משימות, spec §9.7): open tasks by due date, overdue in red and due today marked;
// Edit, Mark done (asks what was done), Delete. Completed and cancelled tasks open in a popup.
import { CircleCheck, ListChecks, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import type { Task } from '../../../domain/types';
import type { AppData } from '../../../services/appData';
import { completeTask, deleteTask, reopenTask } from '../../../services/tasks';
import { useAppData, useWrite } from '../../app/env';
import { useSavedState, useUi } from '../../app/uiStore';
import { DataTable, type Column } from '../../components/DataTable';
import { Modal, useConfirm } from '../../components/Dialog';
import { AccountChip, DateTimeCell, SecurityCell } from '../../components/display';
import { AccountSelect, DateRangeFilter, SearchBox } from '../../components/filters';
import { Alert, Button, Field, Input, Ltr, ScreenHeader, Textarea } from '../../components/ui';
import { describeError } from '../../errors';
import { formatDate } from '../../format';
import {
  defaultClosedTaskFilters,
  defaultOpenTaskFilters,
  dueState,
  filterClosedTasks,
  filterOpenTasks,
  rememberSavedTask,
  savedTask,
  type ClosedTaskFilters,
  type OpenTaskFilters,
} from './taskList';

/** Shared columns: security name and ticker, account, description. */
function useTaskColumns(data: AppData | undefined) {
  const { t } = useTranslation('tasks');
  return useMemo(() => {
    if (!data) return null;
    const sec = (k: Task) => data.securityMap.get(k.securityId);
    const account = (k: Task) => (k.accountId === null ? undefined : data.accountMap.get(k.accountId));
    const cols: Record<'security' | 'name' | 'ticker' | 'account' | 'description', Column<Task>> = {
      // Ticker and name share one column on screen; the export keeps them apart.
      security: {
        id: 'security',
        header: `${t('col.ticker')} / ${t('col.name')}`,
        cell: (k) => (sec(k) ? <SecurityCell ticker={sec(k)!.ticker} name={sec(k)!.name} /> : ''),
        sortValue: (k) => sec(k)?.ticker,
        noExport: true,
      },
      name: { id: 'name', header: t('col.name'), cell: () => null, sortValue: (k) => sec(k)?.name, exportOnly: true },
      ticker: { id: 'ticker', header: t('col.ticker'), cell: () => null, sortValue: (k) => sec(k)?.ticker, exportOnly: true },
      account: {
        id: 'account',
        header: t('col.account'),
        cell: (k) => (account(k) ? <AccountChip account={account(k)} /> : <span className="text-slate-400">{t('common:common.none')}</span>),
        sortValue: (k) => account(k)?.name,
        exportValue: (k) => account(k)?.name ?? null,
      },
      description: {
        id: 'description',
        header: t('col.description'),
        cell: (k) => <span className="whitespace-pre-line">{k.description}</span>,
        sortValue: (k) => k.description,
        wrap: true,
      },
    };
    return cols;
  }, [data, t]);
}

export function TasksScreen() {
  const { t } = useTranslation('tasks');
  const data = useAppData();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { run, error } = useWrite();
  const globalAccount = useUi((s) => s.accountFilter);
  const today = nowInJerusalem().date;
  // A remembered filter wins; the account starts as the global account filter (spec §7.1).
  const [saved, setFilters] = useSavedState<Partial<OpenTaskFilters>>('ui.filters.tasks', {});
  const filters = useMemo<OpenTaskFilters>(() => ({ ...defaultOpenTaskFilters(globalAccount), ...saved }), [saved, globalAccount]);
  const [keepId, setKeepId] = useState<number | null>(() => savedTask());
  const patch = (p: Partial<OpenTaskFilters>) => {
    rememberSavedTask(null);
    setKeepId(null);
    setFilters((prev) => ({ ...prev, ...p }));
  };
  const [doneOpen, setDoneOpen] = useState(false);
  const [completing, setCompleting] = useState<Task | null>(null);

  const rows = useMemo(() => (data ? filterOpenTasks(data.tasks, filters, data.securityMap, keepId) : []), [data, filters, keepId]);
  const shared = useTaskColumns(data);

  const columns = useMemo<Column<Task>[]>(() => {
    if (!shared) return [];
    return [
      {
        id: 'dueDate',
        header: t('col.dueDate'),
        cell: (k) => {
          const state = dueState(k, today);
          return (
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <Ltr>{formatDate(k.dueDate)}</Ltr>
              {state === 'today' && <span className="rounded bg-amber-100 px-1.5 text-xs font-medium text-amber-900">{t('due.today')}</span>}
              {state === 'overdue' && <span className="rounded bg-red-100 px-1.5 text-xs font-medium text-red-800">{t('due.overdue')}</span>}
            </span>
          );
        },
        // Date, then id, as the default order.
        sortValue: (k) => `${k.dueDate} ${String(k.id).padStart(12, '0')}`,
        exportValue: (k) => ({ date: k.dueDate }),
      },
      shared.security,
      shared.name,
      shared.ticker,
      shared.account,
      shared.description,
    ];
  }, [shared, t, today]);

  if (!data) return <p>{t('common:common.loading')}</p>;

  const names = {
    account: (id: number) => data.accountMap.get(id)?.name,
    security: (id: number) => data.securityMap.get(id)?.name,
  };

  async function remove(k: Task) {
    const ok = await confirm({ message: t('delete.message', { description: k.description }), danger: true, confirmLabel: t('common:action.delete') });
    if (ok) await run((env) => deleteTask(env, k.id));
  }

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('title')}>
        <Button variant="primary" onClick={() => navigate('/tasks/new')} data-testid="task-add">
          <Plus className="size-4" />
          {t('add')}
        </Button>
        <Button onClick={() => setDoneOpen(true)} data-testid="tasks-completed">
          <ListChecks className="size-4" />
          {t('completed')}
        </Button>
      </ScreenHeader>

      {error !== null && <Alert>{describeError(error, t, names).message}</Alert>}

      <div className="flex flex-wrap items-end gap-2">
        <SearchBox value={filters.search} onChange={(search) => patch({ search })} placeholder={t('filter.search')} />
        <label className="flex flex-col text-xs text-slate-600">
          {t('filter.account')}
          <AccountSelect accounts={data.accounts} value={filters.account} onChange={(account) => patch({ account })} className="w-48" />
        </label>
        <Button
          variant="ghost"
          onClick={() => {
            rememberSavedTask(null);
            setKeepId(null);
            setFilters({});
          }}
        >
          {t('common:filter.clear')}
        </Button>
      </div>

      <DataTable
        screen="tasks"
        testId="tasks-table"
        exportName="tasks"
        rows={rows}
        columns={columns}
        rowKey={(k) => k.id}
        defaultSort={{ id: 'dueDate', desc: false }}
        rowClassName={(k) => (dueState(k, today) === 'overdue' ? 'bg-red-50! text-red-700 hover:bg-red-100!' : undefined)}
        rowTitle={(k) => (dueState(k, today) === 'overdue' ? t('due.overdue') : undefined)}
        onRowDoubleClick={(k) => navigate(`/tasks/${k.id}`)}
        rowActions={(k) => [
          { id: 'edit', label: t('action.edit'), icon: <Pencil className="size-4" />, onSelect: () => navigate(`/tasks/${k.id}`), testId: `task-edit-${k.id}`, primary: true },
          { id: 'done', label: t('action.done'), icon: <CircleCheck className="size-4 text-gain" />, onSelect: () => setCompleting(k), testId: `task-done-${k.id}` },
          { id: 'delete', label: t('action.delete'), icon: <Trash2 className="size-4" />, onSelect: () => void remove(k), testId: `task-delete-${k.id}`, destructive: true },
        ]}
      />

      {completing && <MarkDoneDialog task={completing} data={data} onClose={() => setCompleting(null)} />}
      {doneOpen && <CompletedTasks data={data} onClose={() => setDoneOpen(false)} />}
    </div>
  );
}

/** "Mark done": asks what was done (required) and completes the task. */
function MarkDoneDialog({ task, data, onClose }: { task: Task; data: AppData; onClose: () => void }) {
  const { t } = useTranslation('tasks');
  const { run, error, busy } = useWrite();
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const sec = data.securityMap.get(task.securityId);
  const described = error ? describeError(error, t) : null;

  async function submit() {
    if (!note.trim()) {
      setMissing(true);
      return;
    }
    const ok = await run(async (env) => {
      await completeTask(env, task.id, note);
      return true;
    });
    if (ok) onClose();
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('doneDialog.title')}
      footer={
        <>
          <Button onClick={onClose}>{t('common:action.cancel')}</Button>
          <Button variant="primary" disabled={busy} onClick={() => void submit()} data-testid="task-done-confirm">
            <CircleCheck className="size-4" />
            {t('doneDialog.confirm')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="text-sm text-slate-700">
          {sec && (
            <div className="font-medium">
              <Ltr>{sec.ticker}</Ltr> — {sec.name}
            </div>
          )}
          <div className="whitespace-pre-line">{task.description}</div>
        </div>
        {described?.message && !described.fields.doneNote && <Alert>{described.message}</Alert>}
        <Field label={t('doneDialog.question')} error={missing ? t('common:error.required') : described?.fields.doneNote}>
          {(p) => (
            <Textarea
              {...p}
              value={note}
              autoFocus
              onChange={(e) => {
                setNote(e.target.value);
                if (e.target.value.trim()) setMissing(false);
              }}
              data-testid="task-done-note"
            />
          )}
        </Field>
      </form>
    </Modal>
  );
}

/** The completed-tasks popup (spec §9.7): newest completion first, ~10 rows visible, scrolling. */
function CompletedTasks({ data, onClose }: { data: AppData; onClose: () => void }) {
  const { t } = useTranslation('tasks');
  const { run, error } = useWrite();
  const today = nowInJerusalem().date;
  const [saved, setFilters] = useSavedState<Partial<ClosedTaskFilters>>('ui.filters.tasksDone', {});
  const filters = useMemo<ClosedTaskFilters>(() => ({ ...defaultClosedTaskFilters(today), ...saved }), [saved, today]);
  const patch = (p: Partial<ClosedTaskFilters>) => setFilters((prev) => ({ ...prev, ...p }));
  const rows = useMemo(() => filterClosedTasks(data.tasks, filters, data.securityMap), [data, filters]);
  const shared = useTaskColumns(data);

  const columns = useMemo<Column<Task>[]>(() => {
    if (!shared) return [];
    const statusText = (k: Task) => t(`status.${k.status}`);
    return [
      {
        id: 'doneAt',
        header: t('col.doneAt'),
        cell: (k) =>
          k.doneAt ? (
            <DateTimeCell iso={k.doneAt} />
          ) : (
            <span className="text-slate-400">{t('common:common.none')}</span>
          ),
        sortValue: (k) => k.doneAt,
      },
      {
        id: 'status',
        header: t('col.status'),
        cell: (k) => (
          <span
            className={
              k.status === 'CANCELLED'
                ? 'rounded bg-slate-200 px-1.5 text-xs font-medium text-slate-700'
                : 'rounded bg-emerald-100 px-1.5 text-xs font-medium text-emerald-800'
            }
          >
            {statusText(k)}
          </span>
        ),
        sortValue: statusText,
      },
      shared.security,
      shared.name,
      shared.ticker,
      shared.account,
      shared.description,
      {
        id: 'doneNote',
        header: t('col.doneNote'),
        cell: (k) => <span className="whitespace-pre-line">{k.doneNote ?? ''}</span>,
        sortValue: (k) => k.doneNote,
        wrap: true,
      },
      { id: 'dueDate', header: t('col.dueDate'), cell: (k) => <Ltr>{formatDate(k.dueDate)}</Ltr>, sortValue: (k) => k.dueDate },
    ];
  }, [shared, t]);

  return (
    <Modal open wide onOpenChange={(open) => !open && onClose()} title={t('completedTitle')} footer={<Button onClick={onClose}>{t('common:action.close')}</Button>}>
      <div className="flex flex-col gap-3" data-testid="tasks-completed-dialog">
        {error !== null && <Alert>{describeError(error, t).message}</Alert>}
        <div className="flex flex-wrap items-end gap-2">
          <SearchBox value={filters.search} onChange={(search) => patch({ search })} placeholder={t('filter.search')} />
          <label className="flex w-full flex-col text-xs text-slate-600 sm:w-48">
            {t('filter.description')}
            <Input value={filters.description} onChange={(e) => patch({ description: e.target.value })} data-testid="tasks-done-filter-description" />
          </label>
          <DateRangeFilter value={filters.range} onChange={(range) => patch({ range })} />
        </div>
        {/* About ten rows visible; the rest scroll (not paged). */}
        <div className="max-h-[30rem] overflow-y-auto">
          <DataTable
            screen="tasksDone"
            testId="tasks-done-table"
            exportName="tasks_done"
            rows={rows}
            columns={columns}
            rowKey={(k) => k.id}
            paged={false}
            defaultSort={null}
            rowClassName={(k) => (k.status === 'CANCELLED' ? 'text-slate-500' : undefined)}
            rowActions={(k) => [
              {
                id: 'reopen',
                label: t('action.reopen'),
                icon: <RotateCcw className="size-4" />,
                onSelect: () => void run((env) => reopenTask(env, k.id)),
                testId: `task-reopen-${k.id}`,
              },
            ]}
          />
        </div>
      </div>
    </Modal>
  );
}
