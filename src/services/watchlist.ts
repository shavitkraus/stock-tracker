// Watchlist (מניות במעקב, spec §9.6). Alert prices are in the security's quote unit (agorot for
// ILA), like every stored price.
import { z } from 'zod';
import { isValidDate } from '../domain/dates';
import { store6 } from '../domain/money';
import { defaultAlertDirection } from '../domain/reminders';
import type { WatchItem } from '../domain/types';
import type { SqlRunner } from '../db/client';
import type { Row } from '../db/protocol';
import { auditedDelete, auditedInsert, auditedUpdate, type AuditOrigin } from '../db/repositories/audit';
import { getRow } from '../db/sql';
import { NotFoundError, ValidationError, write, type ServiceEnv } from './core';

const date = z.string().refine(isValidDate, 'Invalid date');

export const watchSchema = z.object({
  securityId: z.number().int().positive('Required'),
  addedDate: date,
  alertPrice: z.number().positive('Must be greater than zero').nullable().default(null),
  /** Null with an alert price: chosen from the current price (§9.6). */
  alertDirection: z.enum(['ABOVE', 'BELOW']).nullable().default(null),
  notes: z.string().trim().nullable().default(null),
});
export type WatchDraft = z.input<typeof watchSchema>;

function parse(draft: WatchDraft) {
  const r = watchSchema.safeParse(draft);
  if (!r.success) {
    throw new ValidationError(r.error.issues.map((i) => ({ path: i.path.join('.'), code: 'invalid', message: i.message })));
  }
  return r.data;
}

async function values(tx: SqlRunner, w: ReturnType<typeof parse>) {
  const sec = await getRow(tx, 'securities', w.securityId);
  if (!sec) throw new ValidationError([{ path: 'securityId', code: 'not_found', message: 'Security not found' }]);
  const current = sec.current_price === null || sec.current_price === undefined ? null : Number(sec.current_price);
  const alertPrice = w.alertPrice === null ? null : store6(w.alertPrice);
  return {
    security_id: w.securityId,
    added_date: w.addedDate,
    alert_price: alertPrice,
    alert_direction: alertPrice === null ? null : (w.alertDirection ?? defaultAlertDirection(alertPrice, current)),
    notes: w.notes || null,
  };
}

export async function createWatchItem(env: ServiceEnv, draft: WatchDraft, origin: AuditOrigin = 'APP'): Promise<number> {
  const w = parse(draft);
  return write(env, origin, async (ctx) => auditedInsert(ctx, 'watchlist', await values(ctx.tx, w)));
}

export async function updateWatchItem(env: ServiceEnv, id: number, draft: WatchDraft, origin: AuditOrigin = 'APP'): Promise<void> {
  const w = parse(draft);
  return write(env, origin, async (ctx) => {
    if (!(await getRow(ctx.tx, 'watchlist', id))) throw new NotFoundError('Watchlist item', id);
    await auditedUpdate(ctx, 'watchlist', id, await values(ctx.tx, w));
  });
}

export async function deleteWatchItem(env: ServiceEnv, id: number, origin: AuditOrigin = 'APP'): Promise<void> {
  return write(env, origin, async (ctx) => {
    if (!(await getRow(ctx.tx, 'watchlist', id))) throw new NotFoundError('Watchlist item', id);
    await auditedDelete(ctx, 'watchlist', id);
  });
}

const str = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

export function watchItemFromRow(r: Row): WatchItem {
  return {
    id: Number(r.id),
    securityId: Number(r.security_id),
    addedDate: String(r.added_date),
    alertPrice: r.alert_price === null || r.alert_price === undefined ? null : Number(r.alert_price),
    alertDirection: str(r.alert_direction) as WatchItem['alertDirection'],
    notes: str(r.notes),
  };
}

/** Newest first (§9.6 default order), then by id. */
export async function loadWatchlist(r: SqlRunner): Promise<WatchItem[]> {
  return (await r.exec('SELECT * FROM watchlist ORDER BY added_date DESC, id DESC')).map(watchItemFromRow);
}
