// Options and strategies (SPEC_ADDENDUM §D).
import { z } from 'zod';
import { isValidDate, nowInJerusalem } from '../domain/dates';
import { store6, storeMoney } from '../domain/money';
import { optionsToExpire } from '../domain/options';
import { catalogByKey, STRATEGY_CATALOG, type CatalogStrategy } from '../domain/strategyCatalog';
import type { OptionStrategy, StrategyLeg } from '../domain/types';
import type { SqlRunner } from '../db/client';
import type { Row } from '../db/protocol';
import { auditedDelete, auditedInsert, auditedUpdate, type AuditOrigin, type WriteContext } from '../db/repositories/audit';
import { loadOptions } from '../db/repositories/read';
import { optionFromRow } from '../db/repositories/rows';
import { getRow } from '../db/sql';
import { NotFoundError, ValidationError, write, type Issue, type ServiceEnv } from './core';
import { rebuildDerived } from './derived';
import { deleteSetting, getSetting, setSetting } from './settings';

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
  /**
   * Manual last price per share in USD (SPEC_ADDENDUM §D.7). Omitted = keep the stored prices;
   * null = clear them; a new value moves the stored last price into prev_price.
   */
  lastPrice: z.number().min(0).nullable().optional(),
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
    const id = await auditedInsert(ctx, 'options', {
      ...values(o, null),
      ...(o.lastPrice === undefined ? {} : (lastPriceValues({}, o.lastPrice, ctx.now) ?? {})),
    });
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
    await auditedUpdate(ctx, 'options', id, {
      ...values(o, reason),
      ...(o.lastPrice === undefined ? {} : (lastPriceValues(before, o.lastPrice, ctx.now) ?? {})),
    });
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

/**
 * Columns for a new manual last price (SPEC_ADDENDUM §D.7): the stored last price becomes the
 * previous one, and the time is recorded. Null clears all three. Returns null when the price is
 * unchanged (nothing to write, the previous price stays).
 */
function lastPriceValues(
  before: { last_price?: unknown },
  price: number | null,
  now: string,
): { last_price: number | null; prev_price: number | null; last_price_at: string | null } | null {
  const old = before.last_price === null || before.last_price === undefined ? null : Number(before.last_price);
  if (price === null) return old === null ? null : { last_price: null, prev_price: null, last_price_at: null };
  const next = store6(price);
  if (old !== null && old === next) return null;
  return { last_price: next, prev_price: old, last_price_at: now };
}

/**
 * Sets the manual last price of an open option (USD per share; option prices are never fetched).
 * The previous last price is kept as prev_price, against which the daily change is measured.
 * Null clears the prices. Audited like every write.
 */
export function setOptionLastPrice(env: ServiceEnv, id: number, price: number | null, origin: AuditOrigin = 'APP'): Promise<void> {
  if (price !== null && !(Number.isFinite(price) && price >= 0)) {
    return Promise.reject(new ValidationError([{ path: 'lastPrice', code: 'not_negative', message: 'Invalid price' }]));
  }
  return write(env, origin, async (ctx) => {
    const row = await getRow(ctx.tx, 'options', id);
    if (!row) throw new NotFoundError('Option', id);
    if (row.close_price !== null && row.close_price !== undefined) {
      throw new ValidationError([{ path: '', code: 'already_closed', message: 'Already closed' }]);
    }
    const v = lastPriceValues(row, price, ctx.now);
    if (v) await auditedUpdate(ctx, 'options', id, v);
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

const strategyLegSchema = z.object({
  side: z.enum(['BUY', 'SELL']),
  type: z.enum(['CALL', 'PUT']),
  quantity: z.number().int().positive(),
  note: z
    .string()
    .trim()
    .nullable()
    .default(null)
    .transform((v) => v || null),
});
const strategySchema = z.object({
  name: z.string().trim().min(1, 'Required'),
  notes: z.string().trim().nullable().default(null),
  // Left out of the draft = left as stored.
  direction: z.enum(['BULLISH', 'BEARISH']).nullable().optional(),
  summary: z.string().trim().nullable().optional(),
  legs: z.array(strategyLegSchema).optional(),
});
export type StrategyDraft = z.input<typeof strategySchema>;

function parseStrategy(draft: StrategyDraft) {
  const r = strategySchema.safeParse(draft);
  if (!r.success) throw new ValidationError(zodIssues(r.error.issues));
  return r.data;
}

const strOrNull = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

/** Column values of a draft; the details only when the draft has them. */
function strategyValues(s: ReturnType<typeof parseStrategy>): Record<string, string | null> {
  return {
    name: s.name,
    notes: s.notes || null,
    ...(s.direction !== undefined && { direction: s.direction }),
    ...(s.summary !== undefined && { summary: s.summary || null }),
    ...(s.legs !== undefined && { legs: s.legs.length ? JSON.stringify(s.legs) : null }),
  };
}

/** The legs column. A value the app did not write (SQL console) reads as no legs, never as a crash. */
function readLegs(v: unknown): StrategyLeg[] {
  if (typeof v !== 'string' || !v) return [];
  try {
    const r = z.array(strategyLegSchema).safeParse(JSON.parse(v));
    return r.success ? r.data : [];
  } catch {
    return [];
  }
}

/** Every strategy, by name. */
export async function loadStrategies(r: SqlRunner): Promise<OptionStrategy[]> {
  return (await r.exec('SELECT id, name, notes, direction, summary, legs, catalog_key, visible FROM option_strategies ORDER BY name COLLATE NOCASE')).map((row) => ({
    id: Number(row.id),
    name: String(row.name),
    notes: strOrNull(row.notes),
    direction: row.direction === 'BULLISH' || row.direction === 'BEARISH' ? row.direction : null,
    summary: strOrNull(row.summary),
    legs: readLegs(row.legs),
    catalogKey: strOrNull(row.catalog_key),
    visible: Number(row.visible ?? 1) !== 0,
  }));
}

/**
 * A strategy of the built-in catalogue: it cannot be renamed or deleted (it is hidden instead).
 * A row whose key is no longer in the catalogue counts as the owner's own.
 */
export function isCatalogStrategy(s: { catalogKey: string | null }): boolean {
  return s.catalogKey !== null && catalogByKey.has(s.catalogKey);
}

const catalogRow = (row: Row): boolean => isCatalogStrategy({ catalogKey: strOrNull(row.catalog_key) });

/**
 * Names are unique ignoring case. When the name belongs to a built-in strategy (which may be
 * hidden), the issue says so (code duplicate_builtin, params.id = that strategy).
 */
async function assertUniqueStrategy(tx: SqlRunner, name: string, exceptId?: number) {
  const rows = await tx.exec('SELECT id, catalog_key FROM option_strategies WHERE name = ? COLLATE NOCASE AND id IS NOT ? ORDER BY id', [
    name,
    exceptId ?? null,
  ]);
  if (!rows.length) return;
  const builtIn = rows.find(catalogRow);
  if (builtIn) {
    throw new ValidationError([
      { path: 'name', code: 'duplicate_builtin', message: 'A built-in strategy (maybe hidden) has this name', params: { id: Number(builtIn.id) } },
    ]);
  }
  throw new ValidationError([{ path: 'name', code: 'duplicate', message: 'A strategy with this name exists' }]);
}

export async function createStrategy(env: ServiceEnv, draft: StrategyDraft, origin: AuditOrigin = 'APP'): Promise<number> {
  const s = parseStrategy(draft);
  return write(env, origin, async (ctx) => {
    await assertUniqueStrategy(ctx.tx, s.name);
    return auditedInsert(ctx, 'option_strategies', strategyValues(s));
  });
}

/**
 * Sets the name, notes and the details given (direction, summary, legs). A catalogue strategy keeps
 * its name and has no details of its own: only its notes change.
 */
export async function updateStrategy(env: ServiceEnv, id: number, draft: StrategyDraft, origin: AuditOrigin = 'APP'): Promise<void> {
  const s = parseStrategy(draft);
  return write(env, origin, async (ctx) => {
    const before = await getRow(ctx.tx, 'option_strategies', id);
    if (!before) throw new NotFoundError('Strategy', id);
    if (catalogRow(before) && s.name !== String(before.name)) {
      throw new ValidationError([{ path: 'name', code: 'catalog_rename', message: 'A built-in strategy cannot be renamed' }]);
    }
    const values = strategyValues(s);
    if (catalogRow(before)) {
      const changed = (['direction', 'summary', 'legs'] as const).find((k) => k in values && values[k] !== null && values[k] !== strOrNull(before[k]));
      if (changed) throw new ValidationError([{ path: changed, code: 'catalog_details', message: 'A built-in strategy keeps its own details' }]);
    }
    await assertUniqueStrategy(ctx.tx, s.name, id);
    await auditedUpdate(ctx, 'option_strategies', id, values);
  });
}

/** Sets only the notes (any strategy, built-in or the owner's own). Empty text clears them. */
export function updateStrategyNotes(env: ServiceEnv, id: number, notes: string | null): Promise<void> {
  const value = notes?.trim() || null;
  return write(env, 'APP', async (ctx) => {
    if (!(await getRow(ctx.tx, 'option_strategies', id))) throw new NotFoundError('Strategy', id);
    await auditedUpdate(ctx, 'option_strategies', id, { notes: value });
  });
}

/**
 * Shows or hides strategies in the list and the option form. Rows already in that state are
 * left alone (no audit entry). Resolves to the number of rows changed.
 */
export function setStrategiesVisible(
  env: ServiceEnv,
  ids: readonly number[],
  visible: boolean,
  origin: AuditOrigin = 'APP',
): Promise<number> {
  return write(env, origin, async (ctx) => {
    let changed = 0;
    for (const id of ids) {
      const row = await getRow(ctx.tx, 'option_strategies', id);
      if (!row) throw new NotFoundError('Strategy', id);
      if ((Number(row.visible) !== 0) === visible) continue;
      await auditedUpdate(ctx, 'option_strategies', id, { visible: visible ? 1 : 0 });
      changed++;
    }
    return changed;
  });
}

export async function setStrategyVisible(env: ServiceEnv, id: number, visible: boolean): Promise<void> {
  await setStrategiesVisible(env, [id], visible);
}

/**
 * Setting with the names of the owner's strategies that the catalogue sync linked to built-in
 * ones (string[]); the Strategies screen shows them once, until dismissed.
 */
export const STRATEGY_LINK_NOTICE = 'strategies.linkedNotice';

export type CatalogSyncAction =
  | { kind: 'insert'; key: string; name: string }
  /** Link an existing row (the owner's own, or one whose key left the catalogue) with the same name. */
  | { kind: 'link'; key: string; name: string; id: number; rowName: string }
  /** The name belongs to another catalogue row: nothing is done. */
  | { kind: 'skip'; key: string; name: string };

/** SQLite's NOCASE folds ASCII letters only. */
const nocase = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** What the sync would do (read only). Entries that already have a row need nothing. */
export async function planCatalogSync(r: SqlRunner, catalog: readonly Pick<CatalogStrategy, 'key' | 'name'>[] = STRATEGY_CATALOG): Promise<CatalogSyncAction[]> {
  const keys = new Set(catalog.map((c) => c.key));
  const rows = (await r.exec('SELECT id, name, catalog_key FROM option_strategies ORDER BY id')).map((row) => ({
    id: Number(row.id),
    name: String(row.name),
    key: strOrNull(row.catalog_key),
  }));
  const have = new Set(rows.map((row) => row.key).filter((k): k is string => k !== null));
  const out: CatalogSyncAction[] = [];
  for (const c of catalog) {
    if (have.has(c.key)) continue;
    const same = rows.filter((row) => nocase(row.name) === nocase(c.name));
    const free = same.find((row) => row.key === null || !keys.has(row.key));
    if (free) {
      out.push({ kind: 'link', key: c.key, name: c.name, id: free.id, rowName: free.name });
      free.key = c.key;
    } else if (same.length === 0) {
      out.push({ kind: 'insert', key: c.key, name: c.name });
      rows.push({ id: -1, name: c.name, key: c.key });
    } else {
      out.push({ kind: 'skip', key: c.key, name: c.name });
    }
    have.add(c.key);
  }
  return out;
}

export interface CatalogSyncResult {
  /** Rows inserted or linked. */
  changed: number;
  /** Names of the owner's rows linked to a built-in strategy. */
  linked: string[];
  /** Catalogue keys left without a row (their name is taken by another catalogue row). */
  skipped: string[];
}

/**
 * Makes sure every catalogue entry has a row: a missing one gets a new visible row named as in
 * the catalogue, or, when a row of the owner's (or one whose key is no longer in the catalogue)
 * already has that name (ignoring case), the key is attached to it and its name is added to the
 * STRATEGY_LINK_NOTICE setting. Existing rows are never renamed. Reads first, and writes nothing
 * when there is nothing to insert or link. Run at app start.
 */
export async function syncStrategyCatalog(
  env: ServiceEnv,
  catalog: readonly Pick<CatalogStrategy, 'key' | 'name'>[] = STRATEGY_CATALOG,
): Promise<CatalogSyncResult> {
  const skippedOf = (plan: CatalogSyncAction[]) => plan.filter((a) => a.kind === 'skip').map((a) => a.key);
  const plan = await planCatalogSync(env.db, catalog);
  const result: CatalogSyncResult = { changed: 0, linked: [], skipped: skippedOf(plan) };
  if (plan.some((a) => a.kind !== 'skip')) {
    await write(env, 'APP', async (ctx) => {
      // Plan again inside the transaction: another tab may have synced meanwhile.
      const actions = await planCatalogSync(ctx.tx, catalog);
      result.skipped = skippedOf(actions);
      for (const a of actions) {
        if (a.kind === 'insert') {
          await auditedInsert(ctx, 'option_strategies', { name: a.name, notes: null, catalog_key: a.key, visible: 1 });
          result.changed++;
        } else if (a.kind === 'link') {
          await auditedUpdate(ctx, 'option_strategies', a.id, { catalog_key: a.key });
          result.changed++;
          result.linked.push(a.rowName);
        }
      }
      if (result.linked.length) {
        const before = (await getSetting<string[]>(ctx.tx, STRATEGY_LINK_NOTICE)) ?? [];
        await setSetting(ctx.tx, STRATEGY_LINK_NOTICE, [...new Set([...(Array.isArray(before) ? before : []), ...result.linked])], ctx.now);
      }
    });
  }
  if (result.skipped.length) console.warn('Strategy catalogue: name taken by another built-in strategy, not added:', result.skipped.join(', '));
  return result;
}

/** Names in the "matched to built-in strategies" notice (empty when none or dismissed). */
export async function strategyLinkNotice(r: SqlRunner): Promise<string[]> {
  const v = await getSetting<unknown>(r, STRATEGY_LINK_NOTICE);
  return Array.isArray(v) ? v.map(String) : [];
}

export function dismissStrategyLinkNotice(env: ServiceEnv): Promise<void> {
  return write(env, 'APP', (ctx) => deleteSetting(ctx.tx, STRATEGY_LINK_NOTICE));
}

/**
 * Deleting a strategy keeps its options; they lose the link. The schema would clear the link by
 * itself (ON DELETE SET NULL), but each option is unlinked here first so the audit log records it.
 * Resolves to the number of options unlinked. A catalogue strategy cannot be deleted (hide it).
 */
export function deleteStrategy(env: ServiceEnv, id: number, origin: AuditOrigin = 'APP'): Promise<number> {
  return write(env, origin, async (ctx) => {
    const before = await getRow(ctx.tx, 'option_strategies', id);
    if (!before) throw new NotFoundError('Strategy', id);
    if (catalogRow(before)) {
      throw new ValidationError([{ path: '', code: 'catalog_delete', message: 'A built-in strategy cannot be deleted; hide it instead' }]);
    }
    const linked = await ctx.tx.exec('SELECT id FROM options WHERE strategy_id = ? ORDER BY id', [id]);
    for (const r of linked) await auditedUpdate(ctx, 'options', Number(r.id), { strategy_id: null });
    await auditedDelete(ctx, 'option_strategies', id);
    return linked.length;
  });
}
