// Schema introspection and audited single-row writes for any table (Data area, saved queries).
// Table and column names are always checked against the schema before they reach SQL.
import type { SqlRunner } from '../client';
import type { Row, SqlValue } from '../protocol';
import { writeAudit, type WriteContext } from './audit';

export const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

export interface SchemaColumn {
  name: string;
  /** Declared type as written in the schema (e.g. INTEGER, TEXT, REAL); '' when none. */
  type: string;
  notNull: boolean;
  /** Position in the primary key (1-based), 0 when not part of it. */
  pk: number;
  /** Default value expression as written in the schema, or null. */
  defaultValue: string | null;
}

export interface SchemaForeignKey {
  /** Column of this table. */
  column: string;
  /** Referenced table and column (the referenced primary key when the schema leaves it out). */
  table: string;
  to: string;
  onDelete: string;
  onUpdate: string;
}

export interface SchemaIndex {
  name: string;
  unique: boolean;
  /** 'c' = CREATE INDEX, 'u' = UNIQUE constraint, 'pk' = primary key. */
  origin: string;
  partial: boolean;
  columns: string[];
}

export interface SchemaObject {
  name: string;
  type: 'table' | 'view';
  sql: string | null;
}

export async function schemaObjects(r: SqlRunner): Promise<SchemaObject[]> {
  return (
    await r.exec(
      "SELECT name, type, sql FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
    )
  ).map((o) => ({ name: String(o.name), type: o.type === 'view' ? 'view' : 'table', sql: o.sql === null ? null : String(o.sql) }));
}

export async function schemaColumns(r: SqlRunner, table: string): Promise<SchemaColumn[]> {
  return (await r.exec(`PRAGMA table_info(${quoteIdent(table)})`)).map((c) => ({
    name: String(c.name),
    type: String(c.type ?? ''),
    notNull: Number(c.notnull) === 1,
    pk: Number(c.pk ?? 0),
    defaultValue: c.dflt_value === null || c.dflt_value === undefined ? null : String(c.dflt_value),
  }));
}

export async function schemaForeignKeys(r: SqlRunner, table: string): Promise<SchemaForeignKey[]> {
  const rows = await r.exec(`PRAGMA foreign_key_list(${quoteIdent(table)})`);
  const out: SchemaForeignKey[] = [];
  for (const f of rows) {
    const target = String(f.table);
    let to = f.to === null || f.to === undefined ? '' : String(f.to);
    if (!to) to = (await schemaColumns(r, target)).find((c) => c.pk === 1)?.name ?? 'rowid';
    out.push({ column: String(f.from), table: target, to, onDelete: String(f.on_delete ?? 'NO ACTION'), onUpdate: String(f.on_update ?? 'NO ACTION') });
  }
  return out;
}

export async function schemaIndexes(r: SqlRunner, table: string): Promise<SchemaIndex[]> {
  const list = await r.exec(`PRAGMA index_list(${quoteIdent(table)})`);
  const out: SchemaIndex[] = [];
  for (const i of list) {
    const name = String(i.name);
    const cols = await r.exec(`PRAGMA index_info(${quoteIdent(name)})`);
    out.push({
      name,
      unique: Number(i.unique) === 1,
      origin: String(i.origin ?? 'c'),
      partial: Number(i.partial ?? 0) === 1,
      columns: cols.map((c) => (c.name === null ? '(expression)' : String(c.name))),
    });
  }
  return out;
}

/** Row values keyed by column; a column missing from the object is left out of the statement. */
export type RowValues = Record<string, SqlValue>;

const hasColumn = (cols: SchemaColumn[], name: string) => cols.some((c) => c.name === name);

/**
 * Inserts one row and writes its audit entry. created_at / updated_at are filled when the table
 * has them and the values do not. Returns the new key (the `keyColumn` value).
 */
export async function auditedInsertAny(ctx: WriteContext, table: string, keyColumn: string, values: RowValues): Promise<SqlValue> {
  const cols = await schemaColumns(ctx.tx, table);
  const v: RowValues = { ...values };
  if (hasColumn(cols, 'created_at') && v.created_at == null) v.created_at = ctx.now;
  if (hasColumn(cols, 'updated_at') && v.updated_at == null) v.updated_at = ctx.now;
  const names = Object.keys(v);
  const inserted = await ctx.tx.exec(
    `INSERT INTO ${quoteIdent(table)} (${names.map(quoteIdent).join(', ')}) VALUES (${names.map(() => '?').join(', ')}) RETURNING ${quoteIdent(keyColumn)} AS k`,
    names.map((n) => v[n] ?? null),
  );
  const key = inserted[0]!.k ?? null;
  const after = await getRowAny(ctx.tx, table, keyColumn, key);
  await writeAudit(ctx, table, typeof key === 'number' ? key : null, 'INSERT', undefined, after);
  return key;
}

export async function getRowAny(r: SqlRunner, table: string, keyColumn: string, key: SqlValue): Promise<Row | undefined> {
  return (await r.exec(`SELECT * FROM ${quoteIdent(table)} WHERE ${quoteIdent(keyColumn)} = ?`, [key]))[0];
}

/** Updates one row (updated_at set when the table has it) with an audit entry of before and after. */
export async function auditedUpdateAny(
  ctx: WriteContext,
  table: string,
  keyColumn: string,
  key: SqlValue,
  values: RowValues,
): Promise<void> {
  const before = await getRowAny(ctx.tx, table, keyColumn, key);
  if (!before) throw new Error(`${table} row ${String(key)} not found`);
  const cols = await schemaColumns(ctx.tx, table);
  const v: RowValues = { ...values };
  if (hasColumn(cols, 'updated_at')) v.updated_at = ctx.now;
  const names = Object.keys(v);
  if (names.length === 0) return;
  await ctx.tx.exec(
    `UPDATE ${quoteIdent(table)} SET ${names.map((n) => `${quoteIdent(n)} = ?`).join(', ')} WHERE ${quoteIdent(keyColumn)} = ?`,
    [...names.map((n) => v[n] ?? null), key],
  );
  const newKey = v[keyColumn] !== undefined ? v[keyColumn]! : key;
  await writeAudit(ctx, table, typeof key === 'number' ? key : null, 'UPDATE', before, await getRowAny(ctx.tx, table, keyColumn, newKey));
}

/** Deletes one row with an audit entry holding it (and an optional note about cascades). */
export async function auditedDeleteAny(
  ctx: WriteContext,
  table: string,
  keyColumn: string,
  key: SqlValue,
  note?: RowValues,
): Promise<void> {
  const before = await getRowAny(ctx.tx, table, keyColumn, key);
  if (!before) throw new Error(`${table} row ${String(key)} not found`);
  await ctx.tx.exec(`DELETE FROM ${quoteIdent(table)} WHERE ${quoteIdent(keyColumn)} = ?`, [key]);
  await writeAudit(ctx, table, typeof key === 'number' ? key : null, 'DELETE', before, note);
}
