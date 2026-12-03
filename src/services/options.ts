// Options and strategies (SPEC_ADDENDUM §D).
import { z } from 'zod';
import { isValidDate } from '../domain/dates';
import { store6, storeMoney } from '../domain/money';
import { optionsToExpire } from '../domain/options';
import type { SqlRunner } from '../db/client';
import { auditedDelete, auditedInsert, auditedUpdate, type AuditOrigin, type WriteContext } from '../db/repositories/audit';
import { loadOptions } from '../db/repositories/read';
import { optionFromRow } from '../db/repositories/rows';
import { getRow } from '../db/sql';
import { NotFoundError, ValidationError, write, type Issue, type ServiceEnv } from './core';
import { rebuildDerived } from './derived';

const date = z.string().refine(isValidDate, { message: 'Invalid date' });
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().default(null);

export const optionSchema = z.object({
  accountId: z.number().int().positive(),
  underlyingSecurityId: z.number().int().positive(),
  optionType: z.enum(['CALL', 'PUT']),
  side: z.enum(['BUY', 'SELL']),
  expiryDate: date,
  strike: z.number().positive(),
  delta: z.number(),
  iv: z.number(),
  /** Number of contracts; the sign is taken from `side` (−1 for a sale), so 1 and −1 both mean one contract. */
  quantity: z.number().refine((q) => q !== 0, { message: 'Must not be zero' }),
  openDate: date,
  openTime: time,
  openPrice: z.number().min(0),
  openCommission: z.number().min(0).default(0),
  strategyId: z.number().int().positive().nullable().default(null),
  notes: z.string().trim().nullable().default(null),
  // Closing fields: editable after a close (spec: "the close price can be edited").
  closeDate: date.nullable().default(null),
  closeTime: time,
  closePrice: z.number().min(0).nullable().default(null),
  closeCommission: z.number().min(0).default(0),
});
export type OptionDraft = z.input<typeof optionSchema>;

function parse(draft: OptionDraft) {
  const r = optionSchema.safeParse(draft);
  if (!r.success) {
    throw new ValidationError(r.error.issues.map((i) => ({ path: i.path.join('.'), code: 'invalid', message: i.message })));
  }
  const o = r.data;
  const issues: Issue[] = [];
  if ((o.closePrice === null) !== (o.closeDate === null)) {
    issues.push({ path: 'closeDate', code: 'required', message: 'Close date and close price go together' });
  }
  if (o.closeDate !== null && o.closeDate < o.openDate) {
    issues.push({ path: 'closeDate', code: 'before_open', message: 'Close date is before the open date' });
  }
  if (issues.length) throw new ValidationError(issues);
  const contracts = store6(Math.abs(o.quantity));
  return { ...o, quantity: o.side === 'SELL' ? -contracts : contracts };
}

function values(o: ReturnType<typeof parse>, closeReason: 'CLOSED' | 'EXPIRED' | null) {
  return {
    account_id: o.accountId,
    underlying_security_id: o.underlyingSecurityId,
    option_type: o.optionType,
    side: o.side,
    expiry_date: o.expiryDate,
    strike: store6(o.strike),
    delta: store6(o.delta),
    iv: store6(o.iv),
    quantity: o.quantity,
    open_date: o.openDate,
    open_time: o.openTime,
    open_price: store6(o.openPrice),
    open_commission: storeMoney(o.openCommission),
    close_date: o.closeDate,
    close_time: o.closeDate === null ? null : o.closeTime,
    close_price: o.closePrice === null ? null : store6(o.closePrice),
    close_commission: storeMoney(o.closeCommission),
    close_reason: o.closePrice === null ? null : closeReason ?? 'CLOSED',
    strategy_id: o.strategyId,
    notes: o.notes || null,
  };
}

async function checkRefs(tx: SqlRunner, o: ReturnType<typeof parse>) {
  const issues: Issue[] = [];
  if (!(await getRow(tx, 'accounts', o.accountId))) issues.push({ path: 'accountId', code: 'not_found', message: 'Account not found' });
  if (!(await getRow(tx, 'securities', o.underlyingSecurityId))) {
    issues.push({ path: 'underlyingSecurityId', code: 'not_found', message: 'Underlying not found' });
  }
  if (o.strategyId !== null && !(await getRow(tx, 'option_strategies', o.strategyId))) {
    issues.push({ path: 'strategyId', code: 'not_found', message: 'Strategy not found' });
  }
  if (issues.length) throw new ValidationError(issues);
}

export async function createOption(env: ServiceEnv, draft: OptionDraft, origin: AuditOrigin = 'APP'): Promise<number> {
  const o = parse(draft);
  return write(env, origin, async (ctx) => {
    await checkRefs(ctx.tx, o);
    const id = await auditedInsert(ctx, 'options', values(o, null));
    await rebuildDerived(ctx.tx, [o.accountId]);
    return id;
  });
}

export async function updateOption(env: ServiceEnv, id: number, draft: OptionDraft, origin: AuditOrigin = 'APP'): Promise<void> {
  const o = parse(draft);
  return write(env, origin, async (ctx) => {
    const before = await getRow(ctx.tx, 'options', id);
    if (!before) throw new NotFoundError('Option', id);
    await checkRefs(ctx.tx, o);
    const reason = before.close_reason === 'EXPIRED' ? 'EXPIRED' : 'CLOSED';
    await auditedUpdate(ctx, 'options', id, values(o, reason));
    await rebuildDerived(ctx.tx, [o.accountId, Number(before.account_id)]);
  });
}

/** "Close": the opposite trade for the whole quantity, recorded on the same option. */
export function closeOption(
  env: ServiceEnv,
  id: number,
  close: { date: string; time?: string | null; price: number; commission?: number },
): Promise<void> {
  return write(env, 'APP', async (ctx) => {
    const row = await getRow(ctx.tx, 'options', id);
    if (!row) throw new NotFoundError('Option', id);
    const o = optionFromRow(row);
    if (o.closePrice !== null) throw new ValidationError([{ path: '', code: 'already_closed', message: 'Already closed' }]);
    if (!isValidDate(close.date) || close.date < o.openDate) {
      throw new ValidationError([{ path: 'closeDate', code: 'invalid', message: 'Invalid close date' }]);
    }
    if (!(close.price >= 0)) throw new ValidationError([{ path: 'closePrice', code: 'invalid', message: 'Invalid price' }]);
    await auditedUpdate(ctx, 'options', id, {
      close_date: close.date,
      close_time: close.time ?? null,
      close_price: store6(close.price),
      close_commission: storeMoney(close.commission ?? 0),
      close_reason: 'CLOSED',
    });
    await rebuildDerived(ctx.tx, [o.accountId]);
  });
}

export function deleteOption(env: ServiceEnv, id: number, origin: AuditOrigin = 'APP'): Promise<void> {
  return write(env, origin, async (ctx) => {
    const row = await getRow(ctx.tx, 'options', id);
    if (!row) throw new NotFoundError('Option', id);
    await auditedDelete(ctx, 'options', id);
    await rebuildDerived(ctx.tx, [Number(row.account_id)]);
  });
}

async function expireIn(ctx: WriteContext, today: string): Promise<number[]> {
  const due = optionsToExpire(await loadOptions(ctx.tx), today);
  for (const o of due) {
    await auditedUpdate(ctx, 'options', o.id, {
      close_date: o.expiryDate,
      close_time: null,
      close_price: 0,
      close_commission: 0,
      close_reason: 'EXPIRED',
    });
  }
  if (due.length) await rebuildDerived(ctx.tx, [...new Set(due.map((o) => o.accountId))]);
  return due.map((o) => o.id);
}

/** Closes at 0, on their expiry date, every open option whose expiry has passed. Run at app start. */
export function expireOptions(env: ServiceEnv, today: string): Promise<number[]> {
  return write(env, 'APP', (ctx) => expireIn(ctx, today));
}

// ---------------------------------------------------------------- strategies

const strategySchema = z.object({ name: z.string().trim().min(1, 'Required'), notes: z.string().trim().nullable().default(null) });
export type StrategyDraft = z.input<typeof strategySchema>;

function parseStrategy(draft: StrategyDraft) {
  const r = strategySchema.safeParse(draft);
  if (!r.success) {
    throw new ValidationError(r.error.issues.map((i) => ({ path: i.path.join('.'), code: 'invalid', message: i.message })));
  }
  return r.data;
}

async function assertUniqueStrategy(tx: SqlRunner, name: string, exceptId?: number) {
  const rows = await tx.exec('SELECT id FROM option_strategies WHERE name = ? AND id IS NOT ?', [name, exceptId ?? null]);
  if (rows.length) throw new ValidationError([{ path: 'name', code: 'duplicate', message: 'A strategy with this name exists' }]);
}

export async function createStrategy(env: ServiceEnv, draft: StrategyDraft): Promise<number> {
  const s = parseStrategy(draft);
  return write(env, 'APP', async (ctx) => {
    await assertUniqueStrategy(ctx.tx, s.name);
    return auditedInsert(ctx, 'option_strategies', { name: s.name, notes: s.notes || null });
  });
}

export async function updateStrategy(env: ServiceEnv, id: number, draft: StrategyDraft): Promise<void> {
  const s = parseStrategy(draft);
  return write(env, 'APP', async (ctx) => {
    if (!(await getRow(ctx.tx, 'option_strategies', id))) throw new NotFoundError('Strategy', id);
    await assertUniqueStrategy(ctx.tx, s.name, id);
    await auditedUpdate(ctx, 'option_strategies', id, { name: s.name, notes: s.notes || null });
  });
}

/** Deleting a strategy keeps its options (they lose the link). */
export function deleteStrategy(env: ServiceEnv, id: number): Promise<void> {
  return write(env, 'APP', (ctx) => auditedDelete(ctx, 'option_strategies', id));
}
