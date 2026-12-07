// Backup, restore and whole-database exports (spec §11.3, §13). The GitHub token never leaves the
// database: the .sqlite copy is made by the worker without it, JSON and XLSX skip it, and a restore
// keeps the token currently in use.
import { nowInJerusalem } from '../domain/dates';
import { LATEST_SCHEMA_VERSION } from '../db/migrate';
import { GITHUB_TOKEN_KEY, type RestoreCommitResult, type RestorePreview, type Row, type SnapshotInfo } from '../db/protocol';
import { writeAudit } from '../db/repositories/audit';
import { quoteIdent, schemaColumns, schemaObjects } from '../db/repositories/tables';
import { JSON_BACKUP_FORMAT, JSON_BACKUP_FORMAT_VERSION, toJsonCell, type JsonBackup, type JsonCell } from '../db/restore';
import { decodeTokenSetting, maskTokenRow } from '../db/secrets';
import type { ExportCell, ExportSheet } from '../ui/export/excel';
import { nowIso, write, type ServiceEnv } from './core';
import { rebuildDerived } from './derived';
import { getSetting, setSetting } from './settings';

export const BACKUP_LAST_AT = 'backup.lastAt';
export const BACKUP_REMINDER_DAYS = 'backup.reminderDays';
export const DEFAULT_REMINDER_DAYS = 7;

/** `stock-tracker-backup_<yyyy-MM-dd_HHmm>.<ext>`, time in Israel like the Excel exports. */
export function backupFileName(ext: 'sqlite' | 'json', now: Date = new Date()): string {
  const { date, time } = nowInJerusalem(now);
  return `stock-tracker-backup_${date}_${time.replace(':', '')}.${ext}`;
}

/** File name of the plain "Download database" (Data area §11.3). */
export function databaseFileName(now: Date = new Date()): string {
  const { date, time } = nowInJerusalem(now);
  return `stock-tracker_${date}_${time.replace(':', '')}.sqlite`;
}

async function baseTableNames(env: ServiceEnv): Promise<string[]> {
  return (await schemaObjects(env.db)).filter((o) => o.type === 'table').map((o) => o.name);
}

async function tokenOf(env: ServiceEnv): Promise<string | null> {
  return decodeTokenSetting((await env.db.exec('SELECT value FROM settings WHERE key = ?', [GITHUB_TOKEN_KEY]))[0]?.value);
}

/** Every row of a table, token row left out and any cell containing the token masked. */
async function tableRows(env: ServiceEnv, table: string, token: string | null): Promise<Row[]> {
  const keyOrder = (await schemaColumns(env.db, table)).find((c) => c.pk === 1)?.name;
  const rows = await env.db.exec(`SELECT * FROM ${quoteIdent(table)}${keyOrder ? ` ORDER BY ${quoteIdent(keyOrder)}` : ''}`);
  return rows.filter((r) => !(table === 'settings' && r.key === GITHUB_TOKEN_KEY)).map((r) => maskTokenRow(table, r, token));
}

// ---------------------------------------------------------------- exports

/** The whole database as a `.sqlite` file without the token ("Download database"). */
export async function exportDatabaseFile(env: ServiceEnv): Promise<{ fileName: string; bytes: Uint8Array }> {
  return { fileName: databaseFileName(env.clock?.() ?? new Date()), bytes: await env.db.exportClean() };
}

/** All tables as one JSON document (format "stock-tracker-backup"); restorable with restorePreview. */
export async function exportAllJson(env: ServiceEnv): Promise<JsonBackup> {
  const token = await tokenOf(env);
  const tables: Record<string, Record<string, JsonCell>[]> = {};
  for (const t of await baseTableNames(env)) {
    tables[t] = (await tableRows(env, t, token)).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, toJsonCell(v)])));
  }
  return {
    format: JSON_BACKUP_FORMAT,
    formatVersion: JSON_BACKUP_FORMAT_VERSION,
    schemaVersion: Number((await env.db.info()).userVersion) || LATEST_SCHEMA_VERSION,
    exportedAt: nowIso(env),
    tables,
  };
}

const toExportCell = (v: Row[string]): ExportCell =>
  v === null || v === undefined ? null : typeof v === 'bigint' ? Number(v) : v instanceof Uint8Array ? `<${v.byteLength} bytes>` : v;

/**
 * All tables as workbook sheets (one per table, raw column names and values, token removed), for
 * src/ui/export/excel.ts `downloadWorkbook('database', sheets)`.
 */
export async function exportAllSheets(env: ServiceEnv, opts: { rtl: boolean }): Promise<ExportSheet[]> {
  const token = await tokenOf(env);
  const sheets: ExportSheet[] = [];
  for (const t of await baseTableNames(env)) {
    const cols = await schemaColumns(env.db, t);
    const rows = await tableRows(env, t, token);
    sheets.push({
      name: t.slice(0, 31),
      columns: cols.map((c) => ({ header: c.name })),
      rows: rows.map((r) => cols.map((c) => toExportCell(r[c.name] ?? null))),
      rtl: opts.rtl,
    });
  }
  return sheets;
}

// ---------------------------------------------------------------- backups

/**
 * Records in the live database that a backup was made at `at` (setting backup.lastAt). Call it
 * only AFTER the file was written or handed to the browser's download: a failed backup must not
 * look like a successful one.
 */
export async function markBackedUp(env: ServiceEnv, at: string = nowIso(env)): Promise<string> {
  await write(env, 'APP', (ctx) => setSetting(ctx.tx, BACKUP_LAST_AT, at, ctx.now));
  return at;
}

/**
 * "Back up now" (§13.1): the token-free `.sqlite` file and its name. backup.lastAt = `at` is set
 * inside the copy only, so the file records when it was made; the live database is NOT marked.
 * The caller writes the file, then calls markBackedUp(env, at).
 */
export async function backupSqlite(env: ServiceEnv): Promise<{ fileName: string; bytes: Uint8Array; at: string }> {
  const at = nowIso(env);
  const bytes = await env.db.exportClean({ [BACKUP_LAST_AT]: JSON.stringify(at) });
  return { fileName: backupFileName('sqlite', env.clock?.() ?? new Date()), bytes, at };
}

/**
 * The optional JSON backup (§13.1): same content as exportAllJson, as text, with backup.lastAt =
 * `at` in the document only. The caller saves it, then calls markBackedUp(env, at).
 */
export async function backupJson(env: ServiceEnv): Promise<{ fileName: string; text: string; at: string }> {
  const at = nowIso(env);
  const doc = await exportAllJson(env);
  const settings = (doc.tables.settings ?? []).filter((r) => r.key !== BACKUP_LAST_AT);
  settings.push({ key: BACKUP_LAST_AT, value: JSON.stringify(at), updated_at: at });
  doc.tables.settings = settings.sort((a, b) => String(a.key).localeCompare(String(b.key)));
  return { fileName: backupFileName('json', env.clock?.() ?? new Date()), text: JSON.stringify(doc), at };
}

export interface BackupStatus {
  lastAt: string | null;
  reminderDays: number;
  /** Newest audit_log time (any recorded change), or null when nothing was ever recorded. */
  lastChangeAt: string | null;
  /** Something was recorded after the last backup (or there is data and no backup yet). */
  changesSinceBackup: boolean;
  /** Show the "backup overdue" banner: changes since the last backup and it is older than reminderDays (or none was made). */
  overdue: boolean;
}

/**
 * State for the backup reminder (§13.2). Changes are judged by audit_log: business writes are
 * audited, settings and automatic price updates are not (so they alone never make a backup due).
 */
export async function backupStatus(env: ServiceEnv): Promise<BackupStatus> {
  // A value that is not a date (hand-edited in the Data area) counts as "no backup".
  const rawLastAt = await getSetting<unknown>(env.db, BACKUP_LAST_AT);
  const lastAt = typeof rawLastAt === 'string' && !Number.isNaN(new Date(rawLastAt).getTime()) ? rawLastAt : null;
  const days = Number(await getSetting<number>(env.db, BACKUP_REMINDER_DAYS));
  const reminderDays = Number.isFinite(days) && days > 0 ? days : DEFAULT_REMINDER_DAYS;
  const lastChange = (await env.db.exec('SELECT MAX(ts) AS ts FROM audit_log'))[0]?.ts;
  const lastChangeAt = lastChange === null || lastChange === undefined ? null : String(lastChange);
  const changesSinceBackup = lastChangeAt !== null && (lastAt === null || new Date(lastChangeAt).getTime() > new Date(lastAt).getTime());
  const now = (env.clock?.() ?? new Date()).getTime();
  const old = lastAt === null || now - new Date(lastAt).getTime() > reminderDays * 86_400_000;
  return { lastAt, reminderDays, lastChangeAt, changesSinceBackup, overdue: changesSinceBackup && old };
}

export async function setBackupReminderDays(env: ServiceEnv, days: number): Promise<void> {
  const d = Math.max(1, Math.round(days));
  await write(env, 'APP', (ctx) => setSetting(ctx.tx, BACKUP_REMINDER_DAYS, d, ctx.now));
}

// ---------------------------------------------------------------- restore

/** First step of a restore from a file: detects `.sqlite` or JSON by content, validates, migrates a copy and counts rows. */
export function previewRestoreFile(env: ServiceEnv, bytes: Uint8Array): Promise<RestorePreview> {
  const head = new TextDecoder().decode(bytes.subarray(0, 16));
  if (head.startsWith('SQLite format 3')) return env.db.restorePreview({ kind: 'sqlite', bytes });
  return env.db.restorePreview({ kind: 'json', text: new TextDecoder().decode(bytes) });
}

/** First step of going back to an automatic snapshot (listSnapshots). */
export function previewRestoreSnapshot(env: ServiceEnv, name: string): Promise<RestorePreview> {
  return env.db.restorePreview({ kind: 'snapshot', name });
}

export function listSnapshots(env: ServiceEnv): Promise<SnapshotInfo[]> {
  return env.db.listSnapshots();
}

export function cancelRestore(env: ServiceEnv, token: string): Promise<void> {
  return env.db.restoreCancel(token);
}

/**
 * Second step, after the owner confirmed the counts: replaces the database (snapshot
 * "pre-restore" first; the current GitHub token is kept), logs origin RESTORE and rebuilds the
 * derived caches. The UI must then reload every query (all data changed).
 */
export async function commitRestore(env: ServiceEnv, token: string, source: string): Promise<RestoreCommitResult> {
  const result = await env.db.restoreCommit(token);
  await write(env, 'RESTORE', async (ctx) => {
    await writeAudit(ctx, 'database', null, 'BULK', undefined, {
      source,
      fromVersion: result.fromVersion,
      toVersion: LATEST_SCHEMA_VERSION,
      counts: JSON.stringify(result.counts),
    });
    await rebuildDerived(ctx.tx);
  });
  return result;
}
