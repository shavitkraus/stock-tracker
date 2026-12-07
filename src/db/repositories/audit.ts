import type { SqlRunner } from '../client';
import { GITHUB_TOKEN_KEY, MASK, type Row } from '../protocol';
import { decodeTokenSetting, maskTokenText } from '../secrets';
import { deleteRow, getRow, insertRow, updateRow, type Values } from '../sql';

export { MASK };

export type AuditOrigin = 'APP' | 'DATA_AREA' | 'SQL_CONSOLE' | 'IMPORT' | 'RESTORE';

/** Everything a write needs: the open transaction, who is writing, and the time. */
export interface WriteContext {
  tx: SqlRunner;
  origin: AuditOrigin;
  /** ISO-8601 UTC timestamp used for created_at / updated_at / audit ts. */
  now: string;
}

const SECRET_SETTING_KEYS = new Set([GITHUB_TOKEN_KEY]);

/**
 * Never let a secret reach the audit log, an export or a grid: the token setting by key, and,
 * when the current token is given, any text value containing it.
 */
export function maskSecrets(table: string, row: Row | Values | undefined, token: string | null = null): Row | Values | undefined {
  if (!row) return row;
  const byValue = maskTokenText(row, token);
  if (table !== 'settings') return byValue;
  return SECRET_SETTING_KEYS.has(String(row.key)) ? { ...byValue, value: MASK } : byValue;
}

async function currentToken(r: SqlRunner): Promise<string | null> {
  return decodeTokenSetting((await r.exec('SELECT value FROM settings WHERE key = ?', [GITHUB_TOKEN_KEY]))[0]?.value);
}

/** Writes one audit_log entry (secrets masked). Used directly for rows without an integer id. */
export async function writeAudit(
  ctx: WriteContext,
  table: string,
  rowId: number | null,
  action: 'INSERT' | 'UPDATE' | 'DELETE' | 'BULK',
  before: Row | Values | undefined,
  after: Row | Values | undefined,
): Promise<void> {
  return log(ctx, table, rowId, action, before, after);
}

async function log(
  ctx: WriteContext,
  table: string,
  rowId: number | null,
  action: 'INSERT' | 'UPDATE' | 'DELETE' | 'BULK',
  before: Row | Values | undefined,
  after: Row | Values | undefined,
): Promise<void> {
  const token = await currentToken(ctx.tx);
  const json = (v: Row | Values | undefined) => (v === undefined ? null : JSON.stringify(maskSecrets(table, v, token)));
  await insertRow(ctx.tx, 'audit_log', {
    ts: ctx.now,
    origin: ctx.origin,
    table_name: table,
    row_id: rowId,
    action,
    before_json: json(before),
    after_json: json(after),
  });
}

/** Insert with created_at / updated_at and an audit entry. Returns the new id. */
export async function auditedInsert(ctx: WriteContext, table: string, values: Values): Promise<number> {
  const id = await insertRow(ctx.tx, table, { ...values, created_at: ctx.now, updated_at: ctx.now });
  await log(ctx, table, id, 'INSERT', undefined, await getRow(ctx.tx, table, id));
  return id;
}

/** Update with updated_at and an audit entry holding the before and after rows. */
export async function auditedUpdate(ctx: WriteContext, table: string, id: number, values: Values): Promise<void> {
  const before = await getRow(ctx.tx, table, id);
  if (!before) throw new Error(`${table} row ${id} not found`);
  await updateRow(ctx.tx, table, id, { ...values, updated_at: ctx.now });
  await log(ctx, table, id, 'UPDATE', before, await getRow(ctx.tx, table, id));
}

/** Delete with an audit entry holding the deleted row. Cascaded rows are covered by a BULK note. */
export async function auditedDelete(ctx: WriteContext, table: string, id: number, cascadeNote?: Values): Promise<void> {
  const before = await getRow(ctx.tx, table, id);
  if (!before) throw new Error(`${table} row ${id} not found`);
  await deleteRow(ctx.tx, table, id);
  await log(ctx, table, id, 'DELETE', before, cascadeNote);
}
