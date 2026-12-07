// Export of SQL console results (spec §11.2): XLSX, CSV and JSON with the raw values and the real
// column names. Pure functions; the screen starts the downloads.
import type { ConsoleColumn, SqlValue } from '../../../../db/protocol';
import type { ExportCell, ExportSheet } from '../../../export/excel';

export interface ResultTable {
  columns: readonly ConsoleColumn[];
  rows: readonly (readonly SqlValue[])[];
}

/** One cell as plain text, as shown in the grid (null → ''; blobs as `<n bytes>`). */
export function cellText(v: SqlValue): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Uint8Array) return `<${v.byteLength} bytes>`;
  return String(v);
}

/** Header names, made unique (`SELECT a.id, b.id` gives `id`, `id_2`) so JSON keys do not collide. */
export function uniqueHeaders(columns: readonly ConsoleColumn[]): string[] {
  const used = new Set<string>();
  return columns.map((c) => {
    const base = c.name || '?';
    let name = base;
    for (let i = 2; used.has(name); i++) name = `${base}_${i}`;
    used.add(name);
    return name;
  });
}

function toExportCell(v: SqlValue): ExportCell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v instanceof Uint8Array) return cellText(v);
  return v;
}

/** One sheet with the raw values (numbers stay numbers, text stays text; no date guessing). */
export function resultSheet(result: ResultTable, opts: { name?: string; rtl: boolean }): ExportSheet {
  return {
    name: (opts.name ?? 'query').slice(0, 31),
    columns: uniqueHeaders(result.columns).map((header) => ({ header })),
    rows: result.rows.map((r) => r.map(toExportCell)),
    rtl: opts.rtl,
  };
}

function csvField(v: SqlValue): string {
  const s = cellText(v);
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** RFC 4180 CSV with a UTF-8 BOM (so Excel reads Hebrew correctly) and CRLF line ends. */
export function resultCsv(result: ResultTable): string {
  const lines = [uniqueHeaders(result.columns).map((h) => csvField(h)).join(',')];
  for (const r of result.rows) lines.push(r.map(csvField).join(','));
  return `﻿${lines.join('\r\n')}\r\n`;
}

function jsonValue(v: SqlValue): string | number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (v instanceof Uint8Array) return cellText(v);
  return v;
}

/** Array of row objects keyed by (unique) column name. */
export function resultJsonRows(result: ResultTable): Record<string, string | number | null>[] {
  const headers = uniqueHeaders(result.columns);
  return result.rows.map((r) => Object.fromEntries(headers.map((h, i) => [h, jsonValue(r[i] ?? null)])));
}

export function resultJson(result: ResultTable): string {
  return JSON.stringify(resultJsonRows(result), null, 2);
}
