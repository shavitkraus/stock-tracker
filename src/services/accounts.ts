// Account management (spec §9.9).
import { z } from 'zod';
import { FEE_KEYS, isEmptyFeeSet, type AccountFees, type FeeKey, type FeeSet } from '../domain/fees';
import { store6, storeMoney } from '../domain/money';
import type { Currency } from '../domain/types';
import type { SqlRunner } from '../db/client';
import { auditedDelete, auditedInsert, auditedUpdate, type AuditOrigin, type WriteContext } from '../db/repositories/audit';
import { getRow } from '../db/sql';
import { NotFoundError, ValidationError, write, type Issue, type ServiceEnv } from './core';
import { rebuildDerived } from './derived';
import { zodIssueCode } from './options';

/** Optional broker identifier: Latin letters and digits only; '' means none. */
const alphanumeric = z
  .string()
  .trim()
  .refine((v) => /^[A-Za-z0-9]*$/.test(v), { message: 'Letters and digits only', params: { code: 'alphanumeric' } })
  .nullable()
  .default(null);

/** A fee amount: optional, a finite number, never negative. */
const feeAmount = z.number().finite().min(0, 'Must not be negative').nullable().default(null);

/** One default-fee set (src/domain/fees.ts). */
export const feeSetSchema = z.object({ perUnit: feeAmount, minimum: feeAmount });
export type FeeSetDraft = z.input<typeof feeSetSchema>;

const feesSchema = z.object({
  STOCK_ILS: feeSetSchema.optional(),
  STOCK_USD: feeSetSchema.optional(),
  OPTION_ILS: feeSetSchema.optional(),
  OPTION_USD: feeSetSchema.optional(),
} satisfies Record<FeeKey, unknown>);

export const accountSchema = z.object({
  name: z.string().trim().min(1, 'Required'),
  tradingPlatform: z.string().trim().nullable().default(null),
  accountNumber: alphanumeric,
  userNumber: alphanumeric,
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Colour must be #rrggbb').default('#3b82f6'),
  isActive: z.boolean().default(true),
  notes: z.string().trim().nullable().default(null),
  /**
   * Default fees by instrument and currency. Left out (undefined) = the stored sets stay as they
   * are (e.g. a Data-area edit of the account row); a set with nothing filled in is removed.
   */
  fees: feesSchema.optional(),
});
export type AccountDraft = z.input<typeof accountSchema>;

function issueCode(i: z.ZodError['issues'][number]): string {
  // Fee amounts use the shared codes (not_negative, required, …); the account's own fields keep theirs.
  if (i.path[0] === 'fees') return zodIssueCode(i);
  return i.code === 'custom' && typeof i.params?.code === 'string' ? i.params.code : 'invalid';
}

function parse(draft: AccountDraft) {
  const r = accountSchema.safeParse(draft);
  if (!r.success) {
    throw new ValidationError(r.error.issues.map((i): Issue => ({ path: i.path.join('.'), code: issueCode(i), message: i.message })));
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
    if (a.fees) await saveAccountFeesIn(ctx, id, a.fees);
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
    if (a.fees) await saveAccountFeesIn(ctx, id, a.fees);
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

// ---------------------------------------------------------------- default fees

const splitKey = (key: FeeKey) => key.split('_') as ['STOCK' | 'OPTION', Currency];

/** Stored form of a set: money 2 dp, per unit 6 dp (spec §4 rounding). */
function feeValues(set: FeeSet) {
  return {
    per_unit: set.perUnit === null ? null : store6(set.perUnit),
    minimum: set.minimum === null ? null : storeMoney(set.minimum),
  };
}

/**
 * Writes the given fee sets of an account (audited, inside the caller's transaction): a filled
 * set is inserted or updated, an empty one deletes the stored row. Keys left out are not touched.
 */
export async function saveAccountFeesIn(ctx: WriteContext, accountId: number, fees: Partial<Record<FeeKey, FeeSet>>): Promise<void> {
  for (const key of FEE_KEYS) {
    const set = fees[key];
    if (set === undefined) continue;
    const [instrument, currency] = splitKey(key);
    const existing = (
      await ctx.tx.exec('SELECT * FROM account_fees WHERE account_id = ? AND instrument = ? AND currency = ?', [accountId, instrument, currency])
    )[0];
    if (isEmptyFeeSet(set)) {
      if (existing) await auditedDelete(ctx, 'account_fees', Number(existing.id));
      continue;
    }
    const v = feeValues(set);
    if (!existing) {
      await auditedInsert(ctx, 'account_fees', { account_id: accountId, instrument, currency, ...v });
    } else if (existing.per_unit !== v.per_unit || existing.minimum !== v.minimum) {
      await auditedUpdate(ctx, 'account_fees', Number(existing.id), v);
    }
  }
}

const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Every account's fee sets, for the app data (the forms compute default commissions from it). */
export async function loadAccountFees(r: SqlRunner): Promise<Map<number, AccountFees>> {
  const out = new Map<number, AccountFees>();
  for (const row of await r.exec('SELECT * FROM account_fees ORDER BY account_id, instrument, currency')) {
    const accountId = Number(row.account_id);
    const fees = out.get(accountId) ?? {};
    fees[`${String(row.instrument)}_${String(row.currency)}` as FeeKey] = {
      perUnit: numOrNull(row.per_unit),
      minimum: numOrNull(row.minimum),
    };
    out.set(accountId, fees);
  }
  return out;
}
