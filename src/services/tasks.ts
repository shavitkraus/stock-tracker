// Tasks (משימות, spec §9.7): a to-do about a security, optionally for one account.
import { z } from 'zod';
import { isValidDate } from '../domain/dates';
import type { Task } from '../domain/types';
import type { SqlRunner } from '../db/client';
import type { Row } from '../db/protocol';
import { auditedDelete, auditedInsert, auditedUpdate, type AuditOrigin } from '../db/repositories/audit';
import { getRow } from '../db/sql';
import { NotFoundError, ValidationError, write, type ServiceEnv } from './core';

export const taskSchema = z.object({
  securityId: z.number().int().positive('Required'),
  accountId: z.number().int().positive().nullable().default(null),
  dueDate: z.string().refine(isValidDate, 'Invalid date'),
  description: z.string().trim().min(1, 'Required'),
});
export type TaskDraft = z.input<typeof taskSchema>;

function parse(draft: TaskDraft) {
  const r = taskSchema.safeParse(draft);
  if (!r.success) {
    throw new ValidationError(r.error.issues.map((i) => ({ path: i.path.join('.'), code: 'invalid', message: i.message })));
  }
  return r.data;
}

async function checkRefs(tx: SqlRunner, t: ReturnType<typeof parse>) {
  if (!(await getRow(tx, 'securities', t.securityId))) {
    throw new ValidationError([{ path: 'securityId', code: 'not_found', message: 'Security not found' }]);
  }
  if (t.accountId !== null && !(await getRow(tx, 'accounts', t.accountId))) {
    throw new ValidationError([{ path: 'accountId', code: 'not_found', message: 'Account not found' }]);
  }
}

const values = (t: ReturnType<typeof parse>) => ({
  security_id: t.securityId,
  account_id: t.accountId,
  due_date: t.dueDate,
  description: t.description,
});

export async function createTask(env: ServiceEnv, draft: TaskDraft, origin: AuditOrigin = 'APP'): Promise<number> {
  const t = parse(draft);
  return write(env, origin, async (ctx) => {
    await checkRefs(ctx.tx, t);
    return auditedInsert(ctx, 'tasks', { ...values(t), status: 'OPEN' });
  });
}

/** Edits the fields of a task; its status is left as it is. */
export async function updateTask(env: ServiceEnv, id: number, draft: TaskDraft, origin: AuditOrigin = 'APP'): Promise<void> {
  const t = parse(draft);
  return write(env, origin, async (ctx) => {
    if (!(await getRow(ctx.tx, 'tasks', id))) throw new NotFoundError('Task', id);
    await checkRefs(ctx.tx, t);
    await auditedUpdate(ctx, 'tasks', id, values(t));
  });
}

/** "Mark done": records what was done and when (§9.7). */
export async function completeTask(env: ServiceEnv, id: number, doneNote: string, origin: AuditOrigin = 'APP'): Promise<void> {
  const note = doneNote.trim();
  if (!note) throw new ValidationError([{ path: 'doneNote', code: 'required', message: 'Required' }]);
  return write(env, origin, async (ctx) => {
    const row = await getRow(ctx.tx, 'tasks', id);
    if (!row) throw new NotFoundError('Task', id);
    if (row.status !== 'OPEN') throw new ValidationError([{ path: '', code: 'not_open', message: 'The task is not open' }]);
    await auditedUpdate(ctx, 'tasks', id, { status: 'DONE', done_at: ctx.now, done_note: note });
  });
}

/** Reopens a done or cancelled task (clears the completion). */
export async function reopenTask(env: ServiceEnv, id: number, origin: AuditOrigin = 'APP'): Promise<void> {
  return write(env, origin, async (ctx) => {
    if (!(await getRow(ctx.tx, 'tasks', id))) throw new NotFoundError('Task', id);
    await auditedUpdate(ctx, 'tasks', id, { status: 'OPEN', done_at: null, done_note: null });
  });
}

export async function deleteTask(env: ServiceEnv, id: number, origin: AuditOrigin = 'APP'): Promise<void> {
  return write(env, origin, async (ctx) => {
    if (!(await getRow(ctx.tx, 'tasks', id))) throw new NotFoundError('Task', id);
    await auditedDelete(ctx, 'tasks', id);
  });
}

const str = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

export function taskFromRow(r: Row): Task {
  return {
    id: Number(r.id),
    securityId: Number(r.security_id),
    accountId: r.account_id === null || r.account_id === undefined ? null : Number(r.account_id),
    dueDate: String(r.due_date),
    description: String(r.description),
    status: String(r.status) as Task['status'],
    doneAt: str(r.done_at),
    doneNote: str(r.done_note),
    createdAt: String(r.created_at),
  };
}

/** Every task, by due date then id. */
export async function loadTasks(r: SqlRunner): Promise<Task[]> {
  return (await r.exec('SELECT * FROM tasks ORDER BY due_date, id')).map(taskFromRow);
}
