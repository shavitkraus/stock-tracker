// Account management (spec §9.9).
import { z } from 'zod';
import type { SqlRunner } from '../db/client';
import { auditedDelete, auditedInsert, auditedUpdate, type AuditOrigin } from '../db/repositories/audit';
import { getRow } from '../db/sql';
import { NotFoundError, ValidationError, write, type ServiceEnv } from './core';
import { rebuildDerived } from './derived';

/** Optional broker identifier: Latin letters and digits only; '' means none. */
const alphanumeric = z
  .string()
  .trim()
  .refine((v) => /^[A-Za-z0-9]*$/.test(v), { message: 'Letters and digits only', params: { code: 'alphanumeric' } })
  .nullable()
  .default(null);

export const accountSchema = z.object({
  name: z.string().trim().min(1, 'Required'),
  tradingPlatform: z.string().trim().nullable().default(null),
  accountNumber: alphanumeric,
  userNumber: alphanumeric,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Colour must be #rrggbb').default('#3b82f6'),
  isActive: z.boolean().default(true),
  notes: z.string().trim().nullable().default(null),
});
export type AccountDraft = z.input<typeof accountSchema>;

function parse(draft: AccountDraft) {
  const r = accountSchema.safeParse(draft);
  if (!r.success) {
    throw new ValidationError(r.error.issues.map((i) => ({ path: i.path.join('.'), code: i.code === 'custom' && typeof i.params?.code === 'string' ? i.params.code : 'invalid', message: i.message })));
  }
  return r.data;
}

const values = (a: ReturnType<typeof parse>) => ({
  name: a.name,
  trading_platform: a.tradingPlatform || null,
  account_number: a.accountNumber || null,
  user_number: a.userNumber || null,
  color: a.color,
  is_active: a.isActive,
  notes: a.notes || null,
});

async function assertUniqueName(tx: SqlRunner, name: string, exceptId?: number) {
  const rows = await tx.exec('SELECT id FROM accounts WHERE name = ? AND id IS NOT ?', [name, exceptId ?? null]);
  if (rows.length) throw new ValidationError([{ path: 'name', code: 'duplicate', message: 'An account with this name exists' }]);
}

export async function createAccount(env: ServiceEnv, draft: AccountDraft, origin: AuditOrigin = 'APP'): Promise<number> {
  const a = parse(draft);
  return write(env, origin, async (ctx) => {
    await assertUniqueName(ctx.tx, a.name);
    const id = await auditedInsert(ctx, 'accounts', values(a));
    await rebuildDerived(ctx.tx, [id]);
    return id;
  });
}

export async function updateAccount(env: ServiceEnv, id: number, draft: AccountDraft, origin: AuditOrigin = 'APP'): Promise<void> {
  const a = parse(draft);
  return write(env, origin, async (ctx) => {
    if (!(await getRow(ctx.tx, 'accounts', id))) throw new NotFoundError('Account', id);
    await assertUniqueName(ctx.tx, a.name, id);
    await auditedUpdate(ctx, 'accounts', id, values(a));
  });
}

export interface AccountDeleteImpact {
  transactions: number;
  tasks: number;
  options: number;
}

async function impactIn(r: SqlRunner, id: number): Promise<AccountDeleteImpact> {
  const count = async (sql: string) => Number((await r.exec(sql, [id]))[0]?.n ?? 0);
  return {
    transactions: await count('SELECT COUNT(*) AS n FROM transactions WHERE account_id = ?'),
    tasks: await count('SELECT COUNT(*) AS n FROM tasks WHERE account_id = ?'),
    options: await count('SELECT COUNT(*) AS n FROM options WHERE account_id = ?'),
  };
}

/** What else goes with the account, for the confirmation text (spec §7.2). */
export function accountDeleteImpact(env: ServiceEnv, id: number): Promise<AccountDeleteImpact> {
  return impactIn(env.db, id);
}

/** Deletes the account and, by cascade, its transactions, tasks, options and caches. */
export function deleteAccount(env: ServiceEnv, id: number, origin: AuditOrigin = 'APP'): Promise<AccountDeleteImpact> {
  return write(env, origin, async (ctx) => {
    const impact = await impactIn(ctx.tx, id);
    await auditedDelete(ctx, 'accounts', id, { cascade: JSON.stringify(impact) });
    return impact;
  });
}
