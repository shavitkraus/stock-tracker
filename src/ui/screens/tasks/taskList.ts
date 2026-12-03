// Pure logic of the Tasks screen (spec §9.7): the open list, the completed-tasks popup and the
// form's prefill.
import { addMonths, nowInJerusalem } from '../../../domain/dates';
import { resolveRange } from '../../components/filters';
import { isTaskOverdue } from '../../../domain/reminders';
import type { AccountFilter, Security, Task } from '../../../domain/types';

type SecInfo = Pick<Security, 'name' | 'ticker'>;

const contains = (text: string | null | undefined, q: string) => (text ?? '').toLocaleLowerCase().includes(q);

function matchesSecurity(task: Task, search: string, securities: ReadonlyMap<number, SecInfo>): boolean {
  const q = search.trim().toLocaleLowerCase();
  if (!q) return true;
  const sec = securities.get(task.securityId);
  return contains(sec?.name, q) || contains(sec?.ticker, q);
}

// ---- open tasks ----

export interface OpenTaskFilters {
  search: string;
  /** 'ALL' or one account; a task without an account matches only 'ALL'. */
  account: AccountFilter;
}

export function defaultOpenTaskFilters(account: AccountFilter): OpenTaskFilters {
  return { search: '', account };
}

/**
 * OPEN tasks passing the filters, by due date then id. `keepId` (the task just saved) is always
 * included so that a save is visibly in the list.
 */
export function filterOpenTasks(
  tasks: readonly Task[],
  f: OpenTaskFilters,
  securities: ReadonlyMap<number, SecInfo>,
  keepId: number | null = null,
): Task[] {
  return tasks
    .filter(
      (k) =>
        k.status === 'OPEN' &&
        (k.id === keepId || ((f.account === 'ALL' || k.accountId === f.account) && matchesSecurity(k, f.search, securities))),
    )
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id - b.id);
}

export type DueState = 'overdue' | 'today' | 'later';

export function dueState(task: Pick<Task, 'status' | 'dueDate'>, today: string): DueState {
  if (isTaskOverdue(task, today)) return 'overdue';
  return task.dueDate === today ? 'today' : 'later';
}

// ---- completed tasks (popup) ----

export interface ClosedTaskFilters {
  search: string;
  /** Completion date range (Jerusalem dates, inclusive). */
  range: { from: string | null; to: string | null };
  description: string;
}

export function defaultClosedTaskFilters(today: string): ClosedTaskFilters {
  return { search: '', range: { from: addMonths(today, -1), to: today }, description: '' };
}

/** The completion date in Asia/Jerusalem, or null (tasks cancelled by a sale have no done time). */
export function closedDate(task: Pick<Task, 'doneAt'>): string | null {
  if (!task.doneAt) return null;
  const d = new Date(task.doneAt);
  return Number.isNaN(d.getTime()) ? task.doneAt.slice(0, 10) : nowInJerusalem(d).date;
}

/**
 * DONE and CANCELLED tasks passing the filters, newest completion first. Tasks without a
 * completion time (cancelled automatically) cannot be placed in a date range, so they always
 * pass the date filter, and they come last (by due date, newest first).
 */
export function filterClosedTasks(tasks: readonly Task[], f: ClosedTaskFilters, securities: ReadonlyMap<number, SecInfo>): Task[] {
  const desc = f.description.trim().toLocaleLowerCase();
  return tasks
    .filter((k) => {
      if (k.status === 'OPEN') return false;
      if (!matchesSecurity(k, f.search, securities)) return false;
      if (desc && !contains(k.description, desc)) return false;
      const d = closedDate(k);
      const range = resolveRange(f.range);
      if (d !== null && ((range.from !== null && d < range.from) || (range.to !== null && d > range.to))) return false;
      return true;
    })
    .sort((a, b) => {
      if (a.doneAt && b.doneAt) return b.doneAt.localeCompare(a.doneAt) || b.id - a.id;
      if (a.doneAt || b.doneAt) return a.doneAt ? -1 : 1;
      return b.dueDate.localeCompare(a.dueDate) || b.id - a.id;
    });
}

// ---- form ----

/** Positive integer id from a query-string value, else null. */
export function idParam(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return n > 0 ? n : null;
}

/** `?security=<id>&account=<id>` — tasks are created from a holding, a security or the watchlist. */
export function parseTaskPrefill(params: URLSearchParams): { securityId: number | null; accountId: number | null } {
  return { securityId: idParam(params.get('security')), accountId: idParam(params.get('account')) };
}

/** The task saved last by the form; the list keeps it visible until a filter changes. */
let lastSaved: number | null = null;
export function rememberSavedTask(id: number | null): void {
  lastSaved = id;
}
export function savedTask(): number | null {
  return lastSaved;
}
