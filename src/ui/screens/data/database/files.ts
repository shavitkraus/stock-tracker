// File helpers shared by the SQL console, the Database page and Settings → Backup: start a
// download, read a chosen file, name exported files, and turn engine errors into text.
import type { TFunction } from 'i18next';
import { nowInJerusalem } from '../../../../domain/dates';
import { DbError } from '../../../../db/protocol';
import { describeError } from '../../../errors';

export const MIME = {
  sqlite: 'application/vnd.sqlite3',
  json: 'application/json',
  csv: 'text/csv;charset=utf-8',
} as const;

/** Starts a browser download of bytes or text. */
export function downloadFile(fileName: string, data: Uint8Array | string, mime: string): void {
  const blob = new Blob([data as BlobPart], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** `<base>_<yyyy-MM-dd_HHmm>.<ext>`, time in Israel like every other export. */
export function stampedFileName(base: string, ext: string, now: Date = new Date()): string {
  const { date, time } = nowInJerusalem(now);
  return `${base}_${date}_${time.replace(':', '')}.${ext}`;
}

export async function readFileBytes(file: Blob): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

export interface DbErrorText {
  /** Translated explanation (by DbError code). */
  message: string;
  /** SQLite's / the engine's own message, shown under it (LTR). */
  detail: string | null;
  code: string | null;
}

/** Namespace and key of a DbError code: console.* → sqlConsole, instance.* (tabs) → common, restore.* / others → backup. */
export function dbErrorKey(code: string): string {
  if (code.startsWith('instance.')) return `common:error.${code}`;
  return code.startsWith('console.') ? `sqlConsole:error.${code}` : `backup:error.${code}`;
}

/** Text for an error from the console or restore: translated by code, plus the engine's message. */
export function describeDbError(err: unknown, t: TFunction): DbErrorText {
  if (err instanceof DbError) {
    const text = t(dbErrorKey(err.code), { defaultValue: '' });
    return { message: text || t('backup:error.generic'), detail: err.message || null, code: err.code };
  }
  return { message: describeError(err, t).message, detail: null, code: null };
}
