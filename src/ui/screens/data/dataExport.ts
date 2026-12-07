// Export of raw Data-area rows (spec §11.1): XLSX, CSV or JSON with the real column names and the
// stored values as they are (no business formatting). The services already mask the GitHub token;
// nothing here ever reads it.
import type { Row, SqlValue } from '../../../db/protocol';
import { nowInJerusalem } from '../../../domain/dates';
import { workbookBytes, type ExportCell, type ExportSheet } from '../../export/excel';

export type ExportFormat = 'xlsx' | 'csv' | 'json';
export const EXPORT_FORMATS: readonly ExportFormat[] = ['xlsx', 'csv', 'json'];

/** A blob as SQLite writes it in SQL: x'0aff'. */
export function blobHex(b: Uint8Array): string {
  let s = '';
  for (const byte of b) s += byte.toString(16).padStart(2, '0');
  return `x'${s}'`;
}

/** The value as plain text; NULL (and a missing column) is ''. */
export function rawText(v: SqlValue | undefined): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Uint8Array) return blobHex(v);
  return String(v);
}

/** One CSV field (RFC 4180): quoted when it holds a comma, quote, line break or edge spaces. */
export function csvField(s: string): string {
  return /[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV text: a header row of column names, then one line per row; NULL is an empty field. */
export function buildCsv(columns: readonly string[], rows: readonly Row[]): string {
  const lines = [columns.map(csvField).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvField(rawText(r[c]))).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

/** A value JSON can hold: blobs as their hex text, big integers as numbers when exact, else text. */
export function jsonValue(v: SqlValue | undefined): string | number | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Uint8Array) return blobHex(v);
  if (typeof v === 'bigint') return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
  return v;
}

/** JSON text: an array of objects with the columns in the given order. */
export function buildJson(columns: readonly string[], rows: readonly Row[]): string {
  return JSON.stringify(
    rows.map((r) => Object.fromEntries(columns.map((c) => [c, jsonValue(r[c])]))),
    null,
    2,
  );
}

/** One sheet of raw cells: numbers stay numbers, everything else is the stored text. */
export function buildRawSheet(name: string, columns: readonly string[], rows: readonly Row[], rtl: boolean): ExportSheet {
  return {
    name,
    rtl,
    columns: columns.map((header) => ({ header })),
    rows: rows.map((r) =>
      columns.map((c): ExportCell => {
        const v = jsonValue(r[c]);
        return typeof v === 'number' && !Number.isFinite(v) ? String(v) : v;
      }),
    ),
  };
}

/** `<base>_<yyyy-MM-dd_HHmm>.<ext>` with the time in Israel, as the other exports. */
export function dataFileName(base: string, ext: string, now: Date = new Date()): string {
  const { date, time } = nowInJerusalem(now);
  return `${base}_${date}_${time.replace(':', '')}.${ext}`;
}

export function downloadBlob(fileName: string, data: BlobPart, mime: string): void {
  const url = URL.createObjectURL(new Blob([data], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Builds the file in the chosen format and starts the download. */
export function exportRows(format: ExportFormat, base: string, columns: readonly string[], rows: readonly Row[], rtl: boolean): void {
  if (format === 'csv') {
    // The byte order mark makes Excel read the file as UTF-8 (Hebrew text).
    downloadBlob(dataFileName(base, 'csv'), `﻿${buildCsv(columns, rows)}`, 'text/csv;charset=utf-8');
  } else if (format === 'json') {
    downloadBlob(dataFileName(base, 'json'), buildJson(columns, rows), 'application/json');
  } else {
    const bytes = workbookBytes([buildRawSheet(base.replace(/^data_/, ''), columns, rows, rtl)]);
    downloadBlob(dataFileName(base, 'xlsx'), bytes as BlobPart, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  }
}
