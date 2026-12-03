import type { SqlRunner } from '../client';
import type { Row } from '../protocol';
import { deleteRow, getRow, insertRow, updateRow, type Values } from '../sql';

export type AuditOrigin = 'APP' | 'DATA_AREA' | 'SQL_CONSOLE' | 'IMPORT' | 'RESTORE';

/** Everything a write needs: the open transaction, who is writing, and the time. */
export interface WriteContext {
  tx: SqlRunner;
  origin: AuditOrigin;
  /** ISO-8601 UTC timestamp used for created_at / updated_at / audit ts. */
  now: string;
}

export const MASK = '••••••••';
const SECRET_SETTING_KEYS = new Set(['github.token']);

/** Never let a secret reach the audit log, an export or a grid. */
export function maskSecrets(table: string, row: Row | Values | undefined): Row | Values | undefined {
  if (!row || table !== 'settings') return row;
  return SECRET_SETTING_KEYS.has(String(row.key)) ? { ...row, value: MASK } : row;
}

async function log(
  ctx: WriteContext,
  table: string,
  rowId: number | null,
  action: 'INSERT' | 'UPDATE' | 'DELETE',
  before: Row | Values | undefined,
  after: Row | Values | undefined,
): Promise<void> {
  const json = (v: Row | Values | undefined) => (v === undefined ? null : JSON.stringify(maskSecrets(table, v)));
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
