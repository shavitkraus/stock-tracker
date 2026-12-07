// Whole-database copies: the token-free export (spec §11.3, §13.1) and the staging step of a
// restore (spec §13.3). Engine-independent (in-memory SQLite via sqlite3_deserialize), shared by
// the browser worker and the in-memory test database.
import type { Database, Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { execOn, execScript } from './executor';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, migrate } from './migrate';
import { DbError, GITHUB_TOKEN_KEY, type Row, type SqlValue } from './protocol';
import { containsText, decodeTokenSetting, maskTokenValue } from './secrets';

const SQLITE_MAGIC = 'SQLite format 3\u0000';

/** Tables every database of this app has had since schema version 1. */
export const REQUIRED_TABLES = [
  'accounts',
  'securities',
  'transactions',
  'watchlist',
  'tasks',
  'fx_rates',
  'settings',
  'import_batches',
  'saved_queries',
  'audit_log',
  'holdings_cache',
  'cash_cache',
  'options',
  'option_strategies',
] as const;

export const isSqliteFile = (bytes: Uint8Array): boolean =>
  bytes.byteLength >= 100 && String.fromCharCode(...bytes.subarray(0, 16)) === SQLITE_MAGIC;

/** Opens a private in-memory copy of a database image. */
export function openImage(sqlite3: Sqlite3Static, bytes: Uint8Array): Database {
  if (!isSqliteFile(bytes)) throw new DbError('restore.not_sqlite', 'The file is not an SQLite database');
  const db = new sqlite3.oo1.DB(':memory:');
  const capi = sqlite3.capi;
  const p = sqlite3.wasm.allocFromTypedArray(bytes);
  const rc = capi.sqlite3_deserialize(
    db,
    'main',
    p,
    bytes.byteLength,
    bytes.byteLength,
    capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE,
  );
  if (rc !== 0) {
    db.close();
    throw new DbError('restore.not_sqlite', `The file could not be opened (SQLite code ${rc})`);
  }
  // A WAL-mode header would make the in-memory copy unreadable; this app never uses WAL.
  try {
    execOn(db, 'PRAGMA journal_mode = DELETE');
  } catch {
    /* read-only images keep their mode */
  }
  return db;
}

/** Replaces the content of an open connection with a database image. */
export function replaceContent(sqlite3: Sqlite3Static, db: Database, bytes: Uint8Array): void {
  const capi = sqlite3.capi;
  const p = sqlite3.wasm.allocFromTypedArray(bytes);
  const rc = capi.sqlite3_deserialize(
    db,
    'main',
    p,
    bytes.byteLength,
    bytes.byteLength,
    capi.SQLITE_DESERIALIZE_FREEONCLOSE | capi.SQLITE_DESERIALIZE_RESIZEABLE,
  );
  if (rc !== 0) throw new DbError('restore.failed', `The database could not be replaced (SQLite code ${rc})`);
}

export const exportImage = (sqlite3: Sqlite3Static, db: Database): Uint8Array => sqlite3.capi.sqlite3_js_db_export(db);

/**
 * Removes the GitHub token from a database copy so that no trace of it is left in the file:
 * secure_delete overwrites the deleted cell, VACUUM rebuilds the file without free pages (which
 * may hold older token values from earlier edits).
 */
export function stripToken(db: Database): boolean {
  const had = execOn(db, "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'settings'").length > 0 &&
    execOn(db, 'SELECT 1 FROM settings WHERE key = ?', [GITHUB_TOKEN_KEY]).length > 0;
  execOn(db, 'PRAGMA secure_delete = ON');
  if (had) execOn(db, 'DELETE FROM settings WHERE key = ?', [GITHUB_TOKEN_KEY]);
  execScript(db, 'VACUUM');
  return had;
}

/** Settings written into an export copy only (e.g. backup.lastAt): key → JSON text value. */
export type CopySettings = Record<string, string>;

/**
 * A copy of the database image without the GitHub token (the only export the UI can reach).
 * `settings` are written into the copy only. As a last line of defence the finished image is
 * scanned for the token's bytes and refused (export.token_found) if they are still there.
 */
export function cleanCopy(sqlite3: Sqlite3Static, rawImage: Uint8Array, settings: CopySettings = {}): Uint8Array {
  const db = openImage(sqlite3, rawImage);
  try {
    const token = decodeTokenSetting(readTokenRow(db)?.value);
    const now = new Date().toISOString();
    for (const [key, value] of Object.entries(settings)) {
      if (key === GITHUB_TOKEN_KEY) continue;
      execOn(
        db,
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [key, value, now],
      );
    }
    stripToken(db);
    const image = exportImage(sqlite3, db);
    if (token && containsText(image, token)) {
      throw new DbError('export.token_found', 'The export was stopped: the GitHub token was still found in the copy');
    }
    return image;
  } finally {
    db.close();
  }
}

const userVersion = (db: Database) => Number(execOn(db, 'PRAGMA user_version')[0]?.user_version ?? 0);

/** Names of the base tables (not sqlite_* internals), sorted. */
export function baseTables(db: Database): string[] {
  return execOn(db, "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").map((r) =>
    String(r.name),
  );
}

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

export function tableCounts(db: Database): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of baseTables(db)) out[t] = Number(execOn(db, `SELECT COUNT(*) AS n FROM ${quoteIdent(t)}`)[0]?.n ?? 0);
  return out;
}

export interface Staged {
  db: Database;
  fromVersion: number;
  counts: Record<string, number>;
  foreignKeyProblems: number;
  hadToken: boolean;
}

/**
 * Validates a database image as a backup of this app and brings it to the current schema:
 * not SQLite → restore.not_sqlite; damaged → restore.corrupt; missing tables or version 0 →
 * restore.not_this_app; newer schema → restore.newer_version. An older schema is migrated (in the
 * copy only). Nothing touches the live database.
 */
export function stageImage(sqlite3: Sqlite3Static, bytes: Uint8Array): Staged {
  const source = openImage(sqlite3, bytes);
  let fresh: Database | undefined;
  try {
    let check: string;
    try {
      check = String(execOn(source, 'PRAGMA quick_check')[0]?.quick_check ?? '');
    } catch (err) {
      throw new DbError('restore.corrupt', `The database is damaged: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (check !== 'ok') throw new DbError('restore.corrupt', `The database is damaged: ${check}`);
    const fromVersion = userVersion(source);
    if (fromVersion > LATEST_SCHEMA_VERSION) {
      throw new DbError(
        'restore.newer_version',
        `The backup has schema version ${fromVersion}, newer than this app (${LATEST_SCHEMA_VERSION}). Update the app first.`,
      );
    }
    const sourceTables = new Set(baseTables(source));
    const missing = REQUIRED_TABLES.filter((t) => !sourceTables.has(t));
    if (fromVersion < 1 || missing.length) {
      throw new DbError('restore.not_this_app', `Not a Stock Tracker database${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`);
    }
    const fileToken = decodeTokenSetting(readTokenRow(source)?.value);
    const hadToken = fileToken !== null || readTokenRow(source) !== undefined;

    // Rebuild instead of trusting the file's schema: a fresh database with this app's migrations
    // up to the file's version, then the rows of the known tables and columns only. Triggers,
    // views, indexes or changed tables in the file do not survive; the file's token is not copied.
    fresh = schemaAtVersion(sqlite3, fromVersion);
    execScript(fresh, 'BEGIN');
    for (const table of baseTables(fresh)) {
      if (!sourceTables.has(table)) continue;
      const targetCols = new Set(execOn(fresh, `PRAGMA table_info(${quoteIdent(table)})`).map((c) => String(c.name)));
      const cols = execOn(source, `PRAGMA table_info(${quoteIdent(table)})`)
        .map((c) => String(c.name))
        .filter((c) => targetCols.has(c));
      if (!cols.length) continue;
      const list = cols.map(quoteIdent).join(', ');
      const insert = `INSERT INTO ${quoteIdent(table)} (${list}) VALUES (${cols.map(() => '?').join(', ')})`;
      for (const row of execOn(source, `SELECT ${list} FROM ${quoteIdent(table)}`)) {
        if (table === 'settings' && row.key === GITHUB_TOKEN_KEY) continue;
        const values = cols.map((c) => maskTokenValue(row[c] ?? null, fileToken));
        try {
          execOn(fresh, insert, values);
        } catch (err) {
          throw new DbError('restore.invalid_data', `A row of ${table} does not fit this app's schema: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    execScript(fresh, 'COMMIT');
    const db = fresh;
    migrate({ userVersion: () => userVersion(db), script: (sql) => execScript(db, sql) });
    const foreignKeyProblems = execOn(db, 'PRAGMA foreign_key_check').length;
    const counts = tableCounts(db);
    fresh = undefined;
    return { db, fromVersion, counts, foreignKeyProblems, hadToken };
  } finally {
    source.close();
    fresh?.close();
  }
}

/** An empty in-memory database with this app's schema at `version` (migrations up to it). */
function schemaAtVersion(sqlite3: Sqlite3Static, version: number): Database {
  const db = new sqlite3.oo1.DB(':memory:');
  try {
    execOn(db, 'PRAGMA secure_delete = ON');
    for (const m of MIGRATIONS.filter((x) => x.version <= version)) execScript(db, m.sql);
    execScript(db, `PRAGMA user_version = ${version}`);
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

/**
 * Final step on the staged copy: drop any token it carries, put in the current one (backups never
 * carry it, the restored database keeps the one in use), and return the image to install.
 */
export function finishStaged(sqlite3: Sqlite3Static, staged: Staged, currentToken: Row | undefined): Uint8Array {
  stripToken(staged.db);
  if (currentToken) {
    execOn(staged.db, 'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)', [
      GITHUB_TOKEN_KEY,
      currentToken.value ?? '',
      currentToken.updated_at ?? new Date().toISOString(),
    ]);
  }
  return exportImage(sqlite3, staged.db);
}

export const readTokenRow = (db: Database): Row | undefined =>
  execOn(db, 'SELECT key, value, updated_at FROM settings WHERE key = ?', [GITHUB_TOKEN_KEY])[0];

// ---------------------------------------------------------------- JSON backups

export const JSON_BACKUP_FORMAT = 'stock-tracker-backup';
export const JSON_BACKUP_FORMAT_VERSION = 1;

/** A JSON cell: SQL values, with blobs as { $blob: base64 } and big integers as { $int: "…" }. */
export type JsonCell = string | number | null | { $blob: string } | { $int: string };

export interface JsonBackup {
  format: typeof JSON_BACKUP_FORMAT;
  formatVersion: number;
  schemaVersion: number;
  exportedAt: string;
  /** Rows per table, each row an object keyed by the real column names. */
  tables: Record<string, Record<string, JsonCell>[]>;
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function toJsonCell(v: SqlValue): JsonCell {
  if (v instanceof Uint8Array) return { $blob: toBase64(v) };
  if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : { $int: v.toString() };
  return v;
}

export function fromJsonCell(v: unknown): SqlValue {
  if (v === null || typeof v === 'string' || typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v && typeof v === 'object') {
    if ('$blob' in v && typeof v.$blob === 'string') return fromBase64(v.$blob);
    if ('$int' in v && typeof v.$int === 'string') return BigInt(v.$int);
  }
  throw new DbError('restore.invalid_json', `Unsupported value in the JSON backup: ${JSON.stringify(v)}`);
}

/**
 * Builds a database image from a JSON backup: the schema of the backup's version (migrations up
 * to it), then every row as written. Foreign keys are checked afterwards by stageImage. Only
 * columns that exist in the table are accepted.
 */
export function imageFromJson(sqlite3: Sqlite3Static, text: string): Uint8Array {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new DbError('restore.invalid_json', 'The file is not valid JSON');
  }
  const b = parsed as Partial<JsonBackup> | null;
  if (!b || b.format !== JSON_BACKUP_FORMAT || typeof b.schemaVersion !== 'number' || !b.tables || typeof b.tables !== 'object') {
    throw new DbError('restore.not_this_app', 'Not a Stock Tracker JSON backup');
  }
  if (!Number.isInteger(b.schemaVersion) || b.schemaVersion < 1) {
    throw new DbError('restore.invalid_json', 'The backup\'s schemaVersion must be a positive whole number');
  }
  if (b.schemaVersion > LATEST_SCHEMA_VERSION) {
    throw new DbError(
      'restore.newer_version',
      `The backup has schema version ${b.schemaVersion}, newer than this app (${LATEST_SCHEMA_VERSION}). Update the app first.`,
    );
  }
  const db = schemaAtVersion(sqlite3, b.schemaVersion);
  try {
    const tables = new Set(baseTables(db));
    execScript(db, 'BEGIN');
    for (const [table, rows] of Object.entries(b.tables)) {
      if (!tables.has(table)) throw new DbError('restore.invalid_json', `Unknown table in the JSON backup: ${table}`);
      if (!Array.isArray(rows)) throw new DbError('restore.invalid_json', `Table ${table} is not a list of rows`);
      const columns = new Set(execOn(db, `PRAGMA table_info(${quoteIdent(table)})`).map((c) => String(c.name)));
      for (const row of rows) {
        if (!row || typeof row !== 'object') throw new DbError('restore.invalid_json', `A row of ${table} is not an object`);
        const cols = Object.keys(row);
        const unknown = cols.find((c) => !columns.has(c));
        if (unknown) throw new DbError('restore.invalid_json', `Unknown column ${table}.${unknown}`);
        if (cols.length === 0) continue;
        try {
          execOn(
            db,
            `INSERT INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
            cols.map((c) => fromJsonCell((row as Record<string, unknown>)[c])),
          );
        } catch (err) {
          if (err instanceof DbError) throw err;
          throw new DbError('restore.invalid_json', `A row of ${table} was refused: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    execScript(db, 'COMMIT');
    return exportImage(sqlite3, db);
  } finally {
    db.close();
  }
}

/** Opens a staged restore from any source the protocol knows. */
export function stageSource(
  sqlite3: Sqlite3Static,
  source: { kind: 'sqlite'; bytes: Uint8Array } | { kind: 'json'; text: string },
): Staged {
  return stageImage(sqlite3, source.kind === 'sqlite' ? source.bytes : imageFromJson(sqlite3, source.text));
}
