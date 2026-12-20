// Securities: add / edit / delete, manual price, applying published quotes (spec §6.4, §9.8).
import { z } from 'zod';
import { store6 } from '../domain/money';
import { ratchetTrailing } from '../domain/orders';
import { normaliseQuote } from '../domain/quotes';
import type { Security } from '../domain/types';
import type { SqlRunner } from '../db/client';
import { auditedDelete, auditedInsert, auditedUpdate, type AuditOrigin, type WriteContext } from '../db/repositories/audit';
import { securityFromRow, txFromRow } from '../db/repositories/rows';
import { getRow, updateRow } from '../db/sql';
import { NotFoundError, ValidationError, write, type Issue, type ServiceEnv } from './core';
import type { QuotesFile } from './github';
import { recordRate } from './fx';

export const EXCHANGES = ['TASE', 'NYSE', 'NASDAQ', 'NYSE_ARCA', 'NYSE_AMERICAN', 'OTHER'] as const;
const US_EXCHANGES = new Set(['NYSE', 'NASDAQ', 'NYSE_ARCA', 'NYSE_AMERICAN']);

export const securitySchema = z.object({
  name: z.string().trim().min(1, 'Required'),
  ticker: z.string().trim().min(1, 'Required'),
  exchange: z.enum(EXCHANGES),
  isCustom: z.boolean().default(false),
  /** undefined = derive from ticker and exchange; null = no automatic price. */
  quoteSymbol: z.string().trim().min(1).nullable().optional(),
  currency: z.enum(['USD', 'ILS', 'ILA']),
  securityType: z.enum(['STOCK', 'ETF', 'BOND', 'FUND', 'OTHER']),
  industry: z.string().trim().nullable().default(null),
  referenceNo: z.string().trim().nullable().default(null),
  notes: z.string().trim().nullable().default(null),
});
export type SecurityDraft = z.input<typeof securitySchema>;

/** Yahoo symbol rule (spec §6.4): US → ticker; TASE → ticker + ".TA", a dot becoming a dash (HRL.F7 → HRL-F7.TA); custom → none. */
export function defaultQuoteSymbol(ticker: string, exchange: string, isCustom: boolean): string | null {
  if (isCustom || exchange === 'OTHER') return null;
  return exchange === 'TASE' ? `${ticker.includes('.') ? ticker.toUpperCase().replace(/\./g, '-') : ticker}.TA` : ticker;
}

function parse(draft: SecurityDraft) {
  const r = securitySchema.safeParse(draft);
  const issues: Issue[] = r.success
    ? []
    : r.error.issues.map((i) => ({ path: i.path.join('.'), code: 'invalid', message: i.message }));
  if (!r.success) throw new ValidationError(issues);
  const s = r.data;
  if (s.isCustom !== (s.exchange === 'OTHER')) {
    issues.push({ path: 'exchange', code: 'custom_exchange', message: 'Custom securities use exchange OTHER, and only they do' });
  }
  if (s.exchange === 'TASE' && s.currency === 'USD') {
    issues.push({ path: 'currency', code: 'currency_exchange', message: 'TASE securities are quoted in ILS or agorot' });
  }
  if (US_EXCHANGES.has(s.exchange) && s.currency !== 'USD') {
    issues.push({ path: 'currency', code: 'currency_exchange', message: 'US securities are quoted in USD' });
  }
  if (s.isCustom && s.quoteSymbol) {
    issues.push({ path: 'quoteSymbol', code: 'must_be_empty', message: 'Custom securities have no quote symbol' });
  }
  if (issues.length) throw new ValidationError(issues);
  const quoteSymbol = s.quoteSymbol === undefined ? defaultQuoteSymbol(s.ticker, s.exchange, s.isCustom) : s.quoteSymbol;
  return { ...s, quoteSymbol };
}

const values = (s: ReturnType<typeof parse>) => ({
  name: s.name,
  ticker: s.ticker,
  exchange: s.exchange,
  is_custom: s.isCustom,
  quote_symbol: s.quoteSymbol,
  currency: s.currency,
  security_type: s.securityType,
  industry: s.industry || null,
  reference_no: s.referenceNo || null,
  notes: s.notes || null,
});

async function assertUnique(tx: SqlRunner, ticker: string, exchange: string, exceptId?: number) {
  const rows = await tx.exec('SELECT id FROM securities WHERE ticker = ? AND exchange = ? AND id IS NOT ?', [
    ticker,
    exchange,
    exceptId ?? null,
  ]);
  if (rows.length) {
    throw new ValidationError([{ path: 'ticker', code: 'duplicate', message: 'This ticker already exists on this exchange' }]);
  }
}

export async function createSecurity(
  env: ServiceEnv,
  draft: SecurityDraft,
  opts: { origin?: AuditOrigin; manualPrice?: number | null } = {},
): Promise<number> {
  const s = parse(draft);
  return write(env, opts.origin ?? 'APP', async (ctx) => {
    await assertUnique(ctx.tx, s.ticker, s.exchange);
    const id = await auditedInsert(ctx, 'securities', values(s));
    if (opts.manualPrice !== undefined && opts.manualPrice !== null) await setPriceIn(ctx, id, opts.manualPrice, true);
    return id;
  });
}

export async function updateSecurity(env: ServiceEnv, id: number, draft: SecurityDraft, origin: AuditOrigin = 'APP'): Promise<void> {
  const s = parse(draft);
  return write(env, origin, async (ctx) => {
    const before = await getRow(ctx.tx, 'securities', id);
    if (!before) throw new NotFoundError('Security', id);
    await assertUnique(ctx.tx, s.ticker, s.exchange, id);
    // The quote unit decides how every stored price is read; it cannot change once used.
    if (before.currency !== s.currency) {
      const used = await ctx.tx.exec('SELECT 1 FROM transactions WHERE security_id = ? LIMIT 1', [id]);
      if (used.length) {
        throw new ValidationError([
          { path: 'currency', code: 'currency_locked', message: 'The currency cannot change once transactions use this security' },
        ]);
      }
    }
    await auditedUpdate(ctx, 'securities', id, values(s));
  });
}

// In-transaction variants for the imports (one write for a whole file). Same rules as above.

/** createSecurity inside an open write context. */
export async function createSecurityIn(
  ctx: WriteContext,
  draft: SecurityDraft,
  opts: { manualPrice?: number | null } = {},
): Promise<number> {
  const s = parse(draft);
  await assertUnique(ctx.tx, s.ticker, s.exchange);
  const id = await auditedInsert(ctx, 'securities', values(s));
  if (opts.manualPrice !== undefined && opts.manualPrice !== null) await setPriceIn(ctx, id, opts.manualPrice, true);
  return id;
}

/** updateSecurity inside an open write context. */
export async function updateSecurityIn(ctx: WriteContext, id: number, draft: SecurityDraft): Promise<void> {
  const s = parse(draft);
  const before = await getRow(ctx.tx, 'securities', id);
  if (!before) throw new NotFoundError('Security', id);
  await assertUnique(ctx.tx, s.ticker, s.exchange, id);
  if (before.currency !== s.currency) {
    const used = await ctx.tx.exec('SELECT 1 FROM transactions WHERE security_id = ? LIMIT 1', [id]);
    if (used.length) {
      throw new ValidationError([
        { path: 'currency', code: 'currency_locked', message: 'The currency cannot change once transactions use this security' },
      ]);
    }
  }
  await auditedUpdate(ctx, 'securities', id, values(s));
}

/** setManualPrice inside an open write context. */
export async function setManualPriceIn(ctx: WriteContext, id: number, price: number): Promise<void> {
  const row = await getRow(ctx.tx, 'securities', id);
  if (!row) throw new NotFoundError('Security', id);
  if (!securityFromRow(row).isCustom && !(price > 0)) {
    throw new ValidationError([{ path: 'price', code: 'positive', message: 'Must be greater than zero' }]);
  }
  await setPriceIn(ctx, id, price, true);
}

/** Everything that references a security (for import undo: delete only unreferenced ones). */
export function securityReferencesIn(r: SqlRunner, id: number): Promise<SecurityReferences> {
  return referencesIn(r, id);
}

export interface SecurityReferences {
  transactions: number;
  watchlist: number;
  tasks: number;
  options: number;
}

export class SecurityInUseError extends Error {
  readonly references: SecurityReferences;
  constructor(references: SecurityReferences) {
    super(
      `Security is in use: ${Object.entries(references)
        .filter(([, n]) => n > 0)
        .map(([k, n]) => `${n} ${k}`)
        .join(', ')}`,
    );
    this.name = 'SecurityInUseError';
    this.references = references;
  }
}

async function referencesIn(r: SqlRunner, id: number): Promise<SecurityReferences> {
  const count = async (sql: string) => Number((await r.exec(sql, [id]))[0]?.n ?? 0);
  return {
    transactions: await count('SELECT COUNT(*) AS n FROM transactions WHERE security_id = ?'),
    watchlist: await count('SELECT COUNT(*) AS n FROM watchlist WHERE security_id = ?'),
    tasks: await count('SELECT COUNT(*) AS n FROM tasks WHERE security_id = ?'),
    options: await count('SELECT COUNT(*) AS n FROM options WHERE underlying_security_id = ?'),
  };
}

/** Refused while anything references the security (spec §9.8). */
export function deleteSecurity(env: ServiceEnv, id: number, origin: AuditOrigin = 'APP'): Promise<void> {
  return write(env, origin, async (ctx) => {
    const refs = await referencesIn(ctx.tx, id);
    if (Object.values(refs).some((n) => n > 0)) throw new SecurityInUseError(refs);
    await auditedDelete(ctx, 'securities', id);
  });
}

/** Moves trailing stops up after a price rise (spec §8.6). Not audited individually. */
async function ratchetOrders(ctx: WriteContext, security: Security): Promise<number> {
  if (security.isCustom || security.currentPrice === null) return 0;
  const rows = await ctx.tx.exec(
    "SELECT * FROM transactions WHERE security_id = ? AND type = 'TRAILING_STOP_LOSS' AND order_status = 'ACTIVE'",
    [security.id],
  );
  let moved = 0;
  for (const order of rows.map(txFromRow)) {
    const next = ratchetTrailing(order, security.currentPrice);
    if (!next) continue;
    await updateRow(ctx.tx, 'transactions', order.id, {
      tsl_ref_price: next.refPrice.toNumber(),
      price: next.trigger.toNumber(),
      updated_at: ctx.now,
    });
    moved++;
  }
  return moved;
}

async function setPriceIn(ctx: WriteContext, id: number, price: number, manual: boolean): Promise<void> {
  const fields = {
    current_price: store6(price),
    price_updated_at: ctx.now,
    price_source: manual ? 'MANUAL' : 'AUTO',
    price_status: 'OK',
    price_error: null,
  };
  if (manual) await auditedUpdate(ctx, 'securities', id, fields);
  else await updateRow(ctx.tx, 'securities', id, { ...fields, updated_at: ctx.now });
  const row = await getRow(ctx.tx, 'securities', id);
  if (row) await ratchetOrders(ctx, securityFromRow(row));
}

/** Manual price entry (spec §6.4, §9.11): source MANUAL, last update = now. */
export function setManualPrice(env: ServiceEnv, id: number, price: number): Promise<void> {
  return write(env, 'APP', async (ctx) => {
    const row = await getRow(ctx.tx, 'securities', id);
    if (!row) throw new NotFoundError('Security', id);
    const s = securityFromRow(row);
    if (!s.isCustom && !(price > 0)) {
      throw new ValidationError([{ path: 'price', code: 'positive', message: 'Must be greater than zero' }]);
    }
    await setPriceIn(ctx, id, price, true);
  });
}

export interface ApplyQuotesResult {
  updated: number;
  failed: number;
  /** Symbols in the file's securities that have no entry yet (workflow has not fetched them). */
  missing: number;
}

/**
 * Applies a quotes.json (spec §6.4). OK quotes set the price (units normalised); failures keep the
 * price and its update time and mark the security FAILED. The FX rate is stored in fx_rates.
 * `only` limits it to the securities with those quote symbols ("Update now" on one row): every
 * other security keeps its price, update time and status.
 */
export function applyQuotes(env: ServiceEnv, file: QuotesFile, { only }: { only?: readonly string[] } = {}): Promise<ApplyQuotesResult> {
  return write(env, 'APP', async (ctx) => {
    const result: ApplyQuotesResult = { updated: 0, failed: 0, missing: 0 };
    const rows = await ctx.tx.exec('SELECT * FROM securities WHERE is_custom = 0 AND quote_symbol IS NOT NULL');
    const wanted = only ? new Set(only) : null;
    for (const s of rows.map(securityFromRow)) {
      if (wanted && !wanted.has(s.quoteSymbol!)) continue;
      const q = file.quotes[s.quoteSymbol!];
      if (!q) {
        result.missing++;
        continue;
      }
      const outcome =
        q.status === 'OK' && typeof q.price === 'number'
          ? normaliseQuote(s.currency, q.price, q.currency ?? null)
          : ({ ok: false, error: q.error ?? q.status } as const);
      if (outcome.ok) {
        await setPriceIn(ctx, s.id, outcome.price, false);
        result.updated++;
      } else {
        await updateRow(ctx.tx, 'securities', s.id, { price_status: 'FAILED', price_error: outcome.error, updated_at: ctx.now });
        result.failed++;
      }
    }
    if (file.fx.status === 'OK' && file.fx.rate && file.fx.rateDate && file.fx.source) {
      await recordRate(ctx.tx, { rate: file.fx.rate, rateDate: file.fx.rateDate, source: file.fx.source, fetchedAt: file.generatedAt });
    }
    return result;
  });
}
