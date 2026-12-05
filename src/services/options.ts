// Options and strategies (SPEC_ADDENDUM §D).
import { z } from 'zod';
import { isValidDate, nowInJerusalem } from '../domain/dates';
import { store6, storeMoney } from '../domain/money';
import { optionsToExpire } from '../domain/options';
import type { OptionStrategy } from '../domain/types';
import type { SqlRunner } from '../db/client';
import { auditedDelete, auditedInsert, auditedUpdate, type AuditOrigin, type WriteContext } from '../db/repositories/audit';
import { loadOptions } from '../db/repositories/read';
import { optionFromRow } from '../db/repositories/rows';
import { getRow } from '../db/sql';
import { NotFoundError, ValidationError, write, type Issue, type ServiceEnv } from './core';
import { rebuildDerived } from './derived';
import { setSetting } from './settings';

/** Setting with the commission used last on an option (open or close); the forms default to it. */
export const OPTION_LAST_COMMISSION = 'options.lastCommission';

const date = z.string().refine(isValidDate, { message: 'Invalid date', params: { code: 'invalid_date' } });
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Invalid time' }).nullable().default(null);

export const optionSchema = z.object({
  accountId: z.number().int().positive(),
  underlyingSecurityId: z.number().int().positive(),
  optionType: z.enum(['CALL', 'PUT']),
  side: z.enum(['BUY', 'SELL']),
  expiryDate: date,
  strike: z.number().positive(),
  delta: z.number(),
  iv: z.number(),
  /**
   * Whole number of contracts; the sign is taken from `side` (−1 for a sale), so 1 and −1 both mean
   * one contract. Whole and non-zero, so nothing can round to the 0 the schema's CHECK refuses.
   */
  quantity: z
    .number()
    .refine((q) => Number.isInteger(q), { message: 'Whole number of contracts', params: { code: 'whole_contracts' } })
    .refine((q) => q !== 0, { message: 'Must not be zero', params: { code: 'not_zero' } }),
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

type ZodIssue = z.ZodError['issues'][number];

/**
 * A stable code for a zod issue, so the UI shows a translated message (common:error.<code>):
 * a missing value → required, a number below its minimum → positive / not_negative, refinements
 * carry their own code in `params.code`.
 */
export function zodIssueCode(i: ZodIssue): string {
  switch (i.code) {
    case 'invalid_type':
      return 'required';
    case 'too_small':
      if (i.origin === 'string') return 'required';
      return i.inclusive && Number(i.minimum) === 0 ? 'not_negative' : 'positive';
    case 'invalid_format':
      return 'invalid_time';
    case 'custom': {
      const code = (i.params as { code?: unknown } | undefined)?.code;
      return typeof code === 'string' ? code : 'invalid';
    }
    default:
      return 'invalid';
  }
}

export const zodIssues = (issues: readonly ZodIssue[]): Issue[] =>
  issues.map((i) => ({ path: i.path.map(String).join('.'), code: zodIssueCode(i), message: i.message }));

type ParsedOption = z.output<typeof optionSchema>;

function crossIssues(o: ParsedOption): Issue[] {
  const issues: Issue[] = [];
  if ((o.closePrice === null) !== (o.closeDate === null)) {
    issues.push({ path: o.closeDate === null ? 'closeDate' : 'closePrice', code: 'required', message: 'Close date and close price go together' });
  }
  if (o.expiryDate < o.openDate) {
    issues.push({ path: 'expiryDate', code: 'before_open', message: 'Expiry date is before the open date' });
  }
  if (o.closeDate !== null && o.closeDate < o.openDate) {
    issues.push({ path: 'closeDate', code: 'before_open', message: 'Close date is before the open date' });
  } else if (o.closeDate !== null && o.closeDate > o.expiryDate) {
    // An option can still be closed on its expiry day, not after it.
    issues.push({ path: 'closeDate', code: 'after_expiry', message: 'Close date is after the expiry date' });
  }
  return issues;
}

/** Today's date in Israel by the environment's clock (the same "today" the expiry runner uses). */
const todayOf = (env: ServiceEnv): string => nowInJerusalem(env.clock?.() ?? new Date()).date;

/** Every validation issue of an option draft (the form runs this before saving; the service on save). */
export function optionIssues(input: unknown): Issue[] {
  const r = optionSchema.safeParse(input);
  return r.success ? crossIssues(r.data) : zodIssues(r.error.issues);
}

function parse(draft: OptionDraft) {
  const r = optionSchema.safeParse(draft);
  if (!r.success) throw new ValidationError(zodIssues(r.error.issues));
  const o = r.data;
  const issues = crossIssues(o);
  if (issues.length) throw new ValidationError(issues);
  const contracts = Math.abs(o.quantity);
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

/**
 * Creates an option. One saved open with its expiry already past is expired in the same write
 * (the daily runner has already run today), so the list shows it expired at once.
 */
export async function createOption(env: ServiceEnv, draft: OptionDraft, origin: AuditOrigin = 'APP'): Promise<number> {
  const o = parse(draft);
  const today = todayOf(env);
  return write(env, origin, async (ctx) => {
    await checkRefs(ctx.tx, o);
    const id = await auditedInsert(ctx, 'options', values(o, null));
    await rebuildDerived(ctx.tx, [o.accountId]);
    await expireIn(ctx, today, [id]);
    if (origin === 'APP') await setSetting(ctx.tx, OPTION_LAST_COMMISSION, storeMoney(o.openCommission), ctx.now);
    return id;
  });
}

/**
 * Updates an option. Refuses to reopen one that was closed meanwhile (e.g. expired automatically
 * while the form was open with an older copy). Expires it in the same write when its new expiry
 * has passed.
 */
export async function updateOption(env: ServiceEnv, id: number, draft: OptionDraft, origin: AuditOrigin = 'APP'): Promise<void> {
  const o = parse(draft);
  const today = todayOf(env);
  return write(env, origin, async (ctx) => {
    const before = await getRow(ctx.tx, 'options', id);
    if (!before) throw new NotFoundError('Option', id);
    if (before.close_price !== null && before.close_price !== undefined && o.closePrice === null) {
      throw new ValidationError([{ path: '', code: 'stale_closed', message: 'The option was closed meanwhile; reload and try again' }]);
    }
    await checkRefs(ctx.tx, o);
    const reason = before.close_reason === 'EXPIRED' ? 'EXPIRED' : 'CLOSED';
    await auditedUpdate(ctx, 'options', id, values(o, reason));
    await rebuildDerived(ctx.tx, [o.accountId, Number(before.account_id)]);
    await expireIn(ctx, today, [id]);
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
    if (!isValidDate(close.date)) throw new ValidationError([{ path: 'closeDate', code: 'invalid_date', message: 'Invalid close date' }]);
    if (close.date < o.openDate) {
      throw new ValidationError([{ path: 'closeDate', code: 'before_open', message: 'Close date is before the open date' }]);
    }
    if (close.date > o.expiryDate) {
      throw new ValidationError([{ path: 'closeDate', code: 'after_expiry', message: 'Close date is after the expiry date' }]);
    }
    if (!(close.price >= 0)) throw new ValidationError([{ path: 'closePrice', code: 'invalid', message: 'Invalid price' }]);
    const commission = close.commission ?? 0;
    if (!(commission >= 0)) throw new ValidationError([{ path: 'closeCommission', code: 'not_negative', message: 'Invalid commission' }]);
    await auditedUpdate(ctx, 'options', id, {
      close_date: close.date,
      close_time: close.time ?? null,
      close_price: store6(close.price),
      close_commission: storeMoney(commission),
      close_reason: 'CLOSED',
    });
    await rebuildDerived(ctx.tx, [o.accountId]);
    await setSetting(ctx.tx, OPTION_LAST_COMMISSION, storeMoney(commission), ctx.now);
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

/** Closes at 0 the open options past expiry (only `onlyIds` when given); returns their ids. */
async function expireIn(ctx: WriteContext, today: string, onlyIds?: readonly number[]): Promise<number[]> {
  const only = onlyIds ? new Set(onlyIds) : null;
  const due = optionsToExpire(await loadOptions(ctx.tx), today).filter((o) => !only || only.has(o.id));
  for (const o of due) {
    await auditedUpdate(ctx, 'options', o.id, {
      // Never before the open date (older data may carry an expiry before it).
      close_date: o.expiryDate < o.openDate ? o.openDate : o.expiryDate,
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
  if (!r.success) throw new ValidationError(zodIssues(r.error.issues));
  return r.data;
}

/** Every strategy, by name. */
export async function loadStrategies(r: SqlRunner): Promise<OptionStrategy[]> {
  return (await r.exec('SELECT id, name, notes FROM option_strategies ORDER BY name COLLATE NOCASE')).map((row) => ({
    id: Number(row.id),
    name: String(row.name),
    notes: row.notes === null || row.notes === undefined || row.notes === '' ? null : String(row.notes),
  }));
}

async function assertUniqueStrategy(tx: SqlRunner, name: string, exceptId?: number) {
  const rows = await tx.exec('SELECT id FROM option_strategies WHERE name = ? COLLATE NOCASE AND id IS NOT ?', [name, exceptId ?? null]);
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

/**
 * Deleting a strategy keeps its options; they lose the link. The schema would clear the link by
 * itself (ON DELETE SET NULL), but each option is unlinked here first so the audit log records it.
 * Resolves to the number of options unlinked.
 */
export function deleteStrategy(env: ServiceEnv, id: number): Promise<number> {
  return write(env, 'APP', async (ctx) => {
    if (!(await getRow(ctx.tx, 'option_strategies', id))) throw new NotFoundError('Strategy', id);
    const linked = await ctx.tx.exec('SELECT id FROM options WHERE strategy_id = ? ORDER BY id', [id]);
    for (const r of linked) await auditedUpdate(ctx, 'options', Number(r.id), { strategy_id: null });
    await auditedDelete(ctx, 'option_strategies', id);
    return linked.length;
  });
}
