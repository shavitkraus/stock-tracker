// Small helpers for single-row writes. Table and column names always come from code, never from input.
import type { SqlRunner } from './client';
import type { Row, SqlValue } from './protocol';

export type Values = Record<string, SqlValue | boolean | undefined>;

function normalise(values: Values): [string[], SqlValue[]] {
  const cols: string[] = [];
  const params: SqlValue[] = [];
  for (const [col, v] of Object.entries(values)) {
    if (v === undefined) continue;
    cols.push(col);
    params.push(typeof v === 'boolean' ? (v ? 1 : 0) : v);
  }
  return [cols, params];
}

export async function insertRow(r: SqlRunner, table: string, values: Values): Promise<number> {
  const [cols, params] = normalise(values);
  const rows = await r.exec(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')}) RETURNING id`,
    params,
  );
  return Number(rows[0]!.id);
}

export async function updateRow(r: SqlRunner, table: string, id: number, values: Values): Promise<void> {
  const [cols, params] = normalise(values);
  if (cols.length === 0) return;
  await r.exec(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...params, id]);
}

export async function getRow(r: SqlRunner, table: string, id: number): Promise<Row | undefined> {
  return (await r.exec(`SELECT * FROM ${table} WHERE id = ?`, [id]))[0];
}

export async function deleteRow(r: SqlRunner, table: string, id: number): Promise<void> {
  await r.exec(`DELETE FROM ${table} WHERE id = ?`, [id]);
}
