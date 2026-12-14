// Data area (spec §11.1): raw access to every table and view, independent of the business screens.
// Reads return raw values with their real column names (no formatting; ILA prices in agorot) and
// the GitHub token masked. Edit mode writes go through the business services (and their zod
// schemas) where they exist, otherwise through SQLite's own constraints; every write is audited
// with origin DATA_AREA and the derived caches are rebuilt afterwards.
import { z } from 'zod';
import { isValidDate } from '../domain/dates';
import { FEE_CURRENCIES, FEE_INSTRUMENTS } from '../domain/fees';
import { store6, storeMoney } from '../domain/money';
import type { SqlRunner } from '../db/client';
import { GITHUB_TOKEN_KEY, MASK, type Row, type SqlValue } from '../db/protocol';
import type { AuditOrigin, WriteContext } from '../db/repositories/audit';
import { txFromRow } from '../db/repositories/rows';
import {
  auditedDeleteAny,
  auditedInsertAny,
  auditedUpdateAny,
  getRowAny,
  quoteIdent,
  schemaColumns,
  schemaForeignKeys,
  schemaObjects,
  type RowValues,
  type SchemaColumn,
  type SchemaForeignKey,
} from '../db/repositories/tables';
import { decodeTokenSetting, maskTokenRow } from '../db/secrets';
import { createAccount, deleteAccount, feeSetSchema, updateAccount, type AccountDraft } from './accounts';
import { ValidationError, write, type Issue, type ServiceEnv } from './core';
import { rebuildDerived } from './derived';
import {
  createOption,
  createStrategy,
  deleteOption,
  deleteStrategy,
  setStrategiesVisible,
  updateOption,
  updateStrategy,
  zodIssues,
  type OptionDraft,
  type StrategyDraft,
} from './options';
import { createSecurityIn, deleteSecurity, setManualPriceIn, updateSecurityIn, type SecurityDraft } from './securities';
import { deleteTask, taskSchema } from './tasks';
import { deleteTransaction, saveTransaction, type TxDraft } from './transactions';
import { createWatchItem, deleteWatchItem, updateWatchItem, type WatchDraft } from './watchlist';

const ORIGIN: AuditOrigin = 'DATA_AREA';

// ---------------------------------------------------------------- catalogue

export type TableKind = 'table' | 'view' | 'cache' | 'audit';

export interface ColumnInfo extends SchemaColumn {
  /** The table and column this column references, when it is a foreign key. */
  references: { table: string; column: string } | null;
  /** Edit mode never changes this column (ids, timestamps, values the app derives). */
  readOnly: boolean;
}

export interface TableInfo {
  name: string;
  kind: TableKind;
  /** Views, caches and audit_log can only be read. */
  readOnly: boolean;
  rowCount: number;
  columns: ColumnInfo[];
  foreignKeys: SchemaForeignKey[];
  /** Column that identifies a row (id, or key for settings); null when rows cannot be addressed. */
  keyColumn: string | null;
  /** How Edit mode validates: through the business service, or by SQLite constraints only. */
  editVia: 'service' | 'constraints' | null;
}

/** Table order in the sidebar: the spec's list first (§11.1), then anything else, then views. */
const TABLE_ORDER = [
  'accounts',
  'account_fees',
  'securities',
  'transactions',
  'watchlist',
  'tasks',
  'options',
  'option_strategies',
  'fx_rates',
  'settings',
  'import_batches',
  'saved_queries',
  'audit_log',
  'holdings_cache',
  'cash_cache',
];
const CACHE_TABLES = new Set(['holdings_cache', 'cash_cache']);
const SERVICE_TABLES = new Set(['accounts', 'account_fees', 'securities', 'transactions', 'watchlist', 'tasks', 'options', 'option_strategies']);

/** Columns Edit mode never writes, besides id / created_at / updated_at. */
const DERIVED_COLUMNS: Record<string, readonly string[]> = {
  securities: ['price_updated_at', 'price_source', 'price_status', 'price_error'],
  options: ['close_reason', 'prev_price', 'last_price_at'],
  option_strategies: ['catalog_key'],
  settings: ['updated_at'],
  saved_queries: ['created_at'],
};
const ALWAYS_READ_ONLY = new Set(['id', 'created_at', 'updated_at']);

function kindOf(name: string, type: 'table' | 'view'): TableKind {
  if (type === 'view') return 'view';
  if (CACHE_TABLES.has(name)) return 'cache';
  if (name === 'audit_log') return 'audit';
  return 'table';
}

const sortIndex = (name: string, kind: TableKind) => {
  const i = TABLE_ORDER.indexOf(name);
  return kind === 'view' ? 2000 : i < 0 ? 1000 : i;
};

async function describeIn(r: SqlRunner, name: string, type: 'table' | 'view'): Promise<TableInfo> {
  const kind = kindOf(name, type);
  const readOnly = kind !== 'table';
  const cols = await schemaColumns(r, name);
  const fks = type === 'table' ? await schemaForeignKeys(r, name) : [];
  const keyColumn = cols.find((c) => c.pk === 1 && cols.filter((x) => x.pk > 0).length === 1)?.name ?? null;
  const derived = new Set(DERIVED_COLUMNS[name] ?? []);
  return {
    name,
    kind,
    readOnly,
    rowCount: Number((await r.exec(`SELECT COUNT(*) AS n FROM ${quoteIdent(name)}`))[0]?.n ?? 0),
    columns: cols.map((c) => {
      const fk = fks.find((f) => f.column === c.name);
      return {
        ...c,
        references: fk ? { table: fk.table, column: fk.to } : null,
        readOnly: readOnly || ALWAYS_READ_ONLY.has(c.name) || derived.has(c.name),
      };
    }),
    foreignKeys: fks,
    keyColumn,
    editVia: readOnly ? null : SERVICE_TABLES.has(name) ? 'service' : 'constraints',
  };
}

/** Every table and v_* view with kind, read-only flag, row count, columns and foreign keys. */
export async function listTables(env: ServiceEnv): Promise<TableInfo[]> {
  const objects = await schemaObjects(env.db);
  const out: TableInfo[] = [];
  for (const o of objects) out.push(await describeIn(env.db, o.name, o.type));
  return out.sort((a, b) => sortIndex(a.name, a.kind) - sortIndex(b.name, b.kind) || a.name.localeCompare(b.name));
}

export async function describeTable(env: ServiceEnv, table: string): Promise<TableInfo> {
  return describeIn(env.db, table, await objectType(env.db, table));
}

async function objectType(r: SqlRunner, table: string): Promise<'table' | 'view'> {
  const o = (await schemaObjects(r)).find((x) => x.name === table);
  if (!o) throw new ValidationError([{ path: '', code: 'unknown_table', message: `No table or view named ${table}` }]);
  return o.type;
}

// ---------------------------------------------------------------- reading

export type ColumnFilter =
  | { column: string; op: 'contains'; value: string }
  | { column: string; op: 'equals'; value: string | number }
  /** Inclusive bounds; numbers compare as numbers, 'YYYY-MM-DD' compares the date part of the value. */
  | { column: string; op: 'range'; min?: string | number | null; max?: string | number | null }
  | { column: string; op: 'isNull' }
  | { column: string; op: 'notNull' };

export interface SortKey {
  column: string;
  dir: 'asc' | 'desc';
}

export interface TableQuery {
  table: string;
  filters?: ColumnFilter[];
  /** Global search: any column whose text contains this (case-insensitive for Latin letters). */
  search?: string;
  /** Multi-column sort, first key first. The key column breaks ties. */
  sort?: SortKey[];
  /** 0-based page. */
  page?: number;
  /** Default 50, at most 5,000. */
  pageSize?: number;
}

/** Column → key (as text) → name of the referenced row; only columns that link to a named row. */
export type LinkLabels = Record<string, Record<string, string>>;

export interface TablePage {
  table: TableInfo;
  /** Raw rows keyed by real column names; the token is masked. */
  rows: Row[];
  /** Rows matching the filters (all pages). */
  total: number;
  page: number;
  pageSize: number;
  /** Names of the rows that the foreign keys on this page point to. */
  labels: LinkLabels;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const numericType = (type: string) => /INT|REAL|FLOA|DOUB|NUM|DEC/i.test(type);
const likePattern = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The table as the Data area reads it: settings with the token value already replaced. */
function sourceOf(table: string): string {
  if (table === 'settings') {
    return `(SELECT key, CASE WHEN key = '${GITHUB_TOKEN_KEY}' THEN '${MASK}' ELSE value END AS value, updated_at FROM settings)`;
  }
  return quoteIdent(table);
}

function buildWhere(info: TableInfo, q: TableQuery): { sql: string; params: SqlValue[] } {
  const parts: string[] = [];
  const params: SqlValue[] = [];
  const col = (name: string) => {
    const c = info.columns.find((x) => x.name === name);
    if (!c) throw new ValidationError([{ path: name, code: 'unknown_column', message: `No column ${name} in ${info.name}` }]);
    return c;
  };
  for (const f of q.filters ?? []) {
    const c = col(f.column);
    const id = quoteIdent(c.name);
    switch (f.op) {
      case 'contains':
        parts.push(`CAST(${id} AS TEXT) LIKE ? ESCAPE '\\'`);
        params.push(likePattern(String(f.value)));
        break;
      case 'equals': {
        const n = typeof f.value === 'number' ? f.value : numericType(c.type) && f.value.trim() !== '' ? Number(f.value) : NaN;
        if (Number.isFinite(n)) {
          parts.push(`${id} = ?`);
          params.push(n);
        } else {
          parts.push(`CAST(${id} AS TEXT) = ?`);
          params.push(String(f.value));
        }
        break;
      }
      case 'range':
        for (const [bound, op] of [
          [f.min, '>='],
          [f.max, '<='],
        ] as const) {
          if (bound === null || bound === undefined || bound === '') continue;
          if (typeof bound === 'number' || (numericType(c.type) && Number.isFinite(Number(bound)))) {
            parts.push(`${id} ${op} ?`);
            params.push(Number(bound));
          } else if (DATE_ONLY.test(bound)) {
            parts.push(`substr(${id}, 1, 10) ${op} ?`);
            params.push(bound);
          } else {
            parts.push(`${id} ${op} ?`);
            params.push(bound);
          }
        }
        break;
      case 'isNull':
        parts.push(`${id} IS NULL`);
        break;
      case 'notNull':
        parts.push(`${id} IS NOT NULL`);
        break;
    }
  }
  const search = q.search?.trim();
  if (search && info.columns.length) {
    parts.push(`(${info.columns.map((c) => `CAST(${quoteIdent(c.name)} AS TEXT) LIKE ? ESCAPE '\\'`).join(' OR ')})`);
    for (let i = 0; i < info.columns.length; i++) params.push(likePattern(search));
  }
  return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', params };
}

function buildOrder(info: TableInfo, sort: SortKey[] | undefined): string {
  const keys = (sort ?? []).map((s) => {
    if (!info.columns.some((c) => c.name === s.column)) {
      throw new ValidationError([{ path: s.column, code: 'unknown_column', message: `No column ${s.column} in ${info.name}` }]);
    }
    return `${quoteIdent(s.column)} ${s.dir === 'desc' ? 'DESC' : 'ASC'}`;
  });
  if (info.keyColumn && !(sort ?? []).some((s) => s.column === info.keyColumn)) keys.push(`${quoteIdent(info.keyColumn)} ASC`);
  return keys.length ? ` ORDER BY ${keys.join(', ')}` : '';
}

async function tokenOf(r: SqlRunner): Promise<string | null> {
  return decodeTokenSetting((await r.exec('SELECT value FROM settings WHERE key = ?', [GITHUB_TOKEN_KEY]))[0]?.value);
}

/** One page of a table or view with filters, global search and multi-column sort. */
export async function readTable(env: ServiceEnv, q: TableQuery): Promise<TablePage> {
  return env.db.transaction(async (tx) => {
    const info = await describeIn(tx, q.table, await objectType(tx, q.table));
    const pageSize = Math.min(5000, Math.max(1, Math.floor(q.pageSize ?? 50)));
    const page = Math.max(0, Math.floor(q.page ?? 0));
    const where = buildWhere(info, q);
    const source = sourceOf(info.name);
    const total = Number((await tx.exec(`SELECT COUNT(*) AS n FROM ${source} AS t${where.sql}`, where.params))[0]?.n ?? 0);
    const rows = await tx.exec(`SELECT * FROM ${source} AS t${where.sql}${buildOrder(info, q.sort)} LIMIT ? OFFSET ?`, [
      ...where.params,
      pageSize,
      page * pageSize,
    ]);
    const token = await tokenOf(tx);
    return { table: info, rows: rows.map((r) => maskTokenRow(info.name, r, token)), total, page, pageSize, labels: await linkLabels(tx, info, rows, token) };
  });
}

/** What to show beside a foreign key's number, by referenced table. */
const LINK_LABELS: Record<string, string> = {
  accounts: 'name',
  securities: "ticker || ' — ' || name",
  option_strategies: 'name',
};

/** Names of the rows that the foreign keys of `rows` point to: column → key → name (token masked). */
async function linkLabels(r: SqlRunner, info: TableInfo, rows: readonly Row[], token: string | null): Promise<LinkLabels> {
  const out: LinkLabels = {};
  for (const c of info.columns) {
    const label = c.references && LINK_LABELS[c.references.table];
    if (!c.references || !label) continue;
    const { table, column } = c.references;
    const keys = [...new Set(rows.map((x) => x[c.name]).filter((v) => v !== null && v !== undefined))];
    const names: Record<string, string> = {};
    for (let i = 0; i < keys.length; i += 500) {
      const part = keys.slice(i, i + 500);
      const found = await r.exec(
        `SELECT ${quoteIdent(column)} AS k, ${label} AS label FROM ${quoteIdent(table)} WHERE ${quoteIdent(column)} IN (${part.map(() => '?').join(', ')})`,
        part as SqlValue[],
      );
      for (const x of found) names[String(x.k)] = String(maskTokenRow(table, x, token).label ?? '');
    }
    out[c.name] = names;
  }
  return out;
}

/** Every row matching the query (no paging), for "export the current view / the whole table". */
export async function readAllRows(env: ServiceEnv, q: Omit<TableQuery, 'page' | 'pageSize'>): Promise<{ table: TableInfo; rows: Row[] }> {
  return env.db.transaction(async (tx) => {
    const info = await describeIn(tx, q.table, await objectType(tx, q.table));
    const where = buildWhere(info, q);
    const rows = await tx.exec(`SELECT * FROM ${sourceOf(info.name)} AS t${where.sql}${buildOrder(info, q.sort)}`, where.params);
    const token = await tokenOf(tx);
    return { table: info, rows: rows.map((r) => maskTokenRow(info.name, r, token)) };
  });
}

/** One row by its key (row detail panel), token masked; undefined when it does not exist. */
export async function getTableRow(env: ServiceEnv, table: string, key: SqlValue): Promise<Row | undefined> {
  const info = await describeTable(env, table);
  if (!info.keyColumn) throw new ValidationError([{ path: '', code: 'no_key', message: `${table} rows have no single key` }]);
  const row = await getRowAny(env.db, table, info.keyColumn, key);
  return row ? maskTokenRow(table, row, await tokenOf(env.db)) : undefined;
}

// ---------------------------------------------------------------- foreign keys

export interface ForeignKeyTarget {
  table: string;
  column: string;
  value: SqlValue;
  /** The referenced row (token masked), or undefined when it does not exist (a broken link). */
  row: Row | undefined;
}

/** "Click a foreign key to jump to the referenced row" (§11.1). Null when the column is not a foreign key or the value is null. */
export async function resolveForeignKey(env: ServiceEnv, table: string, column: string, value: SqlValue): Promise<ForeignKeyTarget | null> {
  const fk = (await schemaForeignKeys(env.db, table)).find((f) => f.column === column);
  if (!fk || value === null) return null;
  const row = await getRowAny(env.db, fk.table, fk.to, value);
  return { table: fk.table, column: fk.to, value, row: row ? maskTokenRow(fk.table, row, await tokenOf(env.db)) : undefined };
}

export interface ForeignKeyChoice {
  key: SqlValue;
  label: string;
}

const LABELS: Record<string, string> = {
  accounts: "name",
  securities: "ticker || ' — ' || name || ' (' || exchange || ')'",
  option_strategies: 'name',
  transactions: "'#' || id || ' ' || trade_date || ' ' || type",
  import_batches: "'#' || id || ' ' || kind || COALESCE(' ' || file_name, '')",
  options: "'#' || id || ' ' || option_type || ' ' || strike || ' ' || expiry_date",
};

/** Values to pick for a foreign key column in Edit mode: key and a readable label, filtered by text. */
export async function foreignKeyChoices(env: ServiceEnv, table: string, column: string, search = '', limit = 50): Promise<ForeignKeyChoice[]> {
  const fk = (await schemaForeignKeys(env.db, table)).find((f) => f.column === column);
  if (!fk) throw new ValidationError([{ path: column, code: 'not_foreign_key', message: `${table}.${column} is not a foreign key` }]);
  const label = LABELS[fk.table] ?? `CAST(${quoteIdent(fk.to)} AS TEXT)`;
  const rows = await env.db.exec(
    `SELECT ${quoteIdent(fk.to)} AS k, ${label} AS label FROM ${quoteIdent(fk.table)} WHERE ${label} LIKE ? ESCAPE '\\' ORDER BY label COLLATE NOCASE LIMIT ?`,
    [likePattern(search.trim()), Math.max(1, Math.min(500, limit))],
  );
  return rows.map((r) => ({ key: r.k ?? null, label: String(r.label ?? r.k) }));
}

// ---------------------------------------------------------------- delete impact

export interface DeleteEffect {
  /** The referencing table and column. */
  table: string;
  column: string;
  /** What SQLite does to those rows: CASCADE (deleted), SET NULL (unlinked), RESTRICT / NO ACTION (blocks the delete). */
  action: string;
  count: number;
  /** 1 = references the deleted row itself; 2 = references a row deleted by a level-1 CASCADE; … */
  depth: number;
  /** For depth > 1: the table whose cascaded rows this effect follows from. */
  via: string | null;
}

export interface DeleteImpact {
  effects: DeleteEffect[];
  /** True when a RESTRICT / NO ACTION reference (at any level) would make SQLite refuse the delete. */
  blocked: boolean;
  /**
   * False: every level of cascades was followed. True only if the chain was deeper than
   * MAX_IMPACT_DEPTH and was cut there (the UI then notes "direct references only").
   */
  firstLevelOnly: boolean;
}

/** Cascades deeper than this are not followed (this schema has at most 3 levels). */
const MAX_IMPACT_DEPTH = 6;

/**
 * What else a delete would touch, for the confirmation text ("Deletes always … state cascades").
 * Follows CASCADE chains to every level (a deleted account deletes its transactions, which may be
 * referenced again). The derived caches (holdings_cache, cash_cache) are left out: they are
 * rebuilt after every change and are not the owner's data.
 */
export async function deleteImpact(env: ServiceEnv, table: string, key: SqlValue): Promise<DeleteImpact> {
  return impactIn(env.db, table, key);
}

async function impactIn(r: SqlRunner, table: string, key: SqlValue): Promise<DeleteImpact> {
  const tables = (await schemaObjects(r)).filter((o) => o.type === 'table' && !CACHE_TABLES.has(o.name)).map((o) => o.name);
  const fksOf = new Map<string, SchemaForeignKey[]>();
  for (const t of tables) fksOf.set(t, await schemaForeignKeys(r, t));
  const info = await describeIn(r, table, 'table');
  const keyCol = info.keyColumn ?? 'rowid';

  const effects: DeleteEffect[] = [];
  let cut = false;
  // `where` selects the rows of `parent` that the delete removes.
  const visit = async (parent: string, where: string, params: SqlValue[], depth: number): Promise<void> => {
    for (const child of tables) {
      for (const fk of fksOf.get(child) ?? []) {
        if (fk.table !== parent) continue;
        const childWhere = `${quoteIdent(fk.column)} IN (SELECT ${quoteIdent(fk.to)} FROM ${quoteIdent(parent)} WHERE ${where})`;
        const n = Number((await r.exec(`SELECT COUNT(*) AS n FROM ${quoteIdent(child)} WHERE ${childWhere}`, params))[0]?.n ?? 0);
        if (n === 0) continue;
        const action = fk.onDelete.toUpperCase();
        effects.push({ table: child, column: fk.column, action, count: n, depth, via: depth > 1 ? parent : null });
        if (action !== 'CASCADE') continue;
        if (depth >= MAX_IMPACT_DEPTH) cut = true;
        else await visit(child, childWhere, params, depth + 1);
      }
    }
  };
  await visit(table, `${quoteIdent(keyCol)} = ?`, [key], 1);
  return { effects, blocked: effects.some((e) => e.action === 'RESTRICT' || e.action === 'NO ACTION'), firstLevelOnly: cut };
}

// ---------------------------------------------------------------- edit mode

export interface DataWriteOptions {
  /** transactions only: save even when the holdings check fails (repair; the UI asks twice). */
  force?: boolean;
}

/** Input from the edit form: raw column names; strings are converted per column type. */
export type DataValues = Record<string, unknown>;

const camelToSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/** Service issues use camelCase field names; the Data area shows real column names. */
function toColumnIssues(err: unknown): unknown {
  if (err instanceof ValidationError) {
    return new ValidationError(err.issues.map((i) => ({ ...i, path: i.path ? camelToSnake(i.path.split('.')[0]!) : '' })));
  }
  return err;
}

/** SQLite constraint failures as field issues. */
function constraintIssue(err: unknown): unknown {
  const msg = err instanceof Error ? err.message : String(err);
  const m = /(UNIQUE|NOT NULL|CHECK|FOREIGN KEY) constraint failed(?::\s*([\w.]+))?/i.exec(msg);
  if (!m) return err;
  const column = m[2]?.includes('.') ? m[2].split('.')[1]! : '';
  const code = m[1]!.toUpperCase() === 'UNIQUE' ? 'duplicate' : m[1]!.toUpperCase() === 'NOT NULL' ? 'required' : m[1]!.toUpperCase() === 'FOREIGN KEY' ? 'foreign_key' : 'constraint';
  return new ValidationError([{ path: column, code, message: msg.replace(/^.*?(\w[\w ]* constraint failed)/i, '$1') }]);
}

async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw constraintIssue(toColumnIssues(err));
  }
}

const DECIMAL = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

function coerce(info: TableInfo, values: DataValues): { values: RowValues; issues: Issue[] } {
  const out: RowValues = {};
  const issues: Issue[] = [];
  for (const [name, raw] of Object.entries(values)) {
    const c = info.columns.find((x) => x.name === name);
    if (!c) {
      issues.push({ path: name, code: 'unknown_column', message: `No column ${name} in ${info.name}` });
      continue;
    }
    if (raw === undefined) continue;
    if (raw === null || raw === '') {
      out[name] = null;
    } else if (typeof raw === 'boolean') {
      out[name] = raw ? 1 : 0;
    } else if (typeof raw === 'number' || typeof raw === 'bigint') {
      out[name] = raw;
    } else if (typeof raw === 'string') {
      if (numericType(c.type)) {
        // Decimal notation only: Number() would also take "0x10", "0b1", "Infinity" or " ".
        const t = raw.trim();
        const n = DECIMAL.test(t) ? Number(t) : NaN;
        if (!Number.isFinite(n)) issues.push({ path: name, code: 'number', message: 'Must be a number' });
        else out[name] = n;
      } else {
        out[name] = raw;
      }
    } else if (raw instanceof Uint8Array) {
      out[name] = raw;
    } else {
      issues.push({ path: name, code: 'invalid', message: 'Unsupported value' });
    }
  }
  return { values: out, issues };
}

const same = (a: SqlValue | undefined, b: SqlValue | undefined) => (a ?? null) === (b ?? null) || String(a) === String(b);

function readOnlyIssues(info: TableInfo, values: RowValues, existing: Row | undefined): Issue[] {
  const issues: Issue[] = [];
  for (const [name, v] of Object.entries(values)) {
    const c = info.columns.find((x) => x.name === name)!;
    if (!c.readOnly) continue;
    if (existing ? same(v, existing[name]) : v === null) continue;
    issues.push({ path: name, code: 'read_only_column', message: `${name} cannot be edited here` });
  }
  return issues;
}

async function editableInfo(env: ServiceEnv, table: string): Promise<TableInfo & { keyColumn: string }> {
  const info = await describeTable(env, table);
  if (info.readOnly || !info.keyColumn) {
    throw new ValidationError([{ path: '', code: 'read_only_table', message: `${table} is read-only (views, caches and audit_log)` }]);
  }
  return info as TableInfo & { keyColumn: string };
}

const num = (v: SqlValue | undefined): number | null => (v === null || v === undefined ? null : Number(v));
const str = (v: SqlValue | undefined): string | null => (v === null || v === undefined ? null : String(v));
const flag = (v: SqlValue | undefined, path: string, issues: Issue[], dflt: boolean): boolean => {
  if (v === null || v === undefined) return dflt;
  if (Number(v) === 0 || Number(v) === 1) return Number(v) === 1;
  issues.push({ path, code: 'invalid', message: 'Must be 0 or 1' });
  return dflt;
};

function failIf(issues: Issue[]): void {
  if (issues.length) throw new ValidationError(issues);
}

// Per-table service adapters. `m` is the merged row (existing values overlaid with the edits).
interface Adapter {
  insert(env: ServiceEnv, m: RowValues, opts: DataWriteOptions): Promise<SqlValue>;
  update(env: ServiceEnv, key: SqlValue, m: RowValues, existing: Row, opts: DataWriteOptions): Promise<void>;
  remove(env: ServiceEnv, key: SqlValue, opts: DataWriteOptions): Promise<void>;
}

function accountDraft(m: RowValues): AccountDraft {
  const issues: Issue[] = [];
  const isActive = flag(m.is_active, 'is_active', issues, true);
  failIf(issues);
  return {
    name: str(m.name) ?? '',
    tradingPlatform: str(m.trading_platform),
    accountNumber: str(m.account_number),
    userNumber: str(m.user_number),
    color: str(m.color) ?? undefined,
    isActive,
    notes: str(m.notes),
  };
}

function securityDraft(m: RowValues): SecurityDraft {
  const issues: Issue[] = [];
  const isCustom = flag(m.is_custom, 'is_custom', issues, false);
  failIf(issues);
  return {
    name: str(m.name) ?? '',
    ticker: str(m.ticker) ?? '',
    exchange: str(m.exchange) as SecurityDraft['exchange'],
    isCustom,
    quoteSymbol: m.quote_symbol === undefined ? undefined : str(m.quote_symbol),
    currency: str(m.currency) as SecurityDraft['currency'],
    securityType: str(m.security_type) as SecurityDraft['securityType'],
    industry: str(m.industry),
    referenceNo: str(m.reference_no),
    notes: str(m.notes),
  };
}

function txDraft(m: RowValues): TxDraft {
  const { id: _id, ...draft } = txFromRow({ ...m, id: 0 } as Row);
  void _id;
  return draft;
}

function watchDraft(m: RowValues): WatchDraft {
  return {
    securityId: num(m.security_id) ?? 0,
    addedDate: str(m.added_date) ?? '',
    alertPrice: num(m.alert_price),
    alertDirection: str(m.alert_direction) as WatchDraft['alertDirection'],
    notes: str(m.notes),
  };
}

/** The legs column is edited as its JSON text; the service checks the content. */
function strategyDraft(m: RowValues): StrategyDraft {
  const legsText = str(m.legs);
  let legs: StrategyDraft['legs'] = [];
  if (legsText) {
    try {
      legs = JSON.parse(legsText) as StrategyDraft['legs'];
    } catch {
      throw new ValidationError([{ path: 'legs', code: 'legs_json', message: 'Not valid JSON' }]);
    }
  }
  return { name: str(m.name) ?? '', notes: str(m.notes), direction: (str(m.direction) || null) as StrategyDraft['direction'], summary: str(m.summary), legs };
}

function optionDraft(m: RowValues): OptionDraft {
  return {
    accountId: num(m.account_id) ?? 0,
    underlyingSecurityId: num(m.underlying_security_id) ?? 0,
    optionType: str(m.option_type) as OptionDraft['optionType'],
    side: str(m.side) as OptionDraft['side'],
    expiryDate: str(m.expiry_date) ?? '',
    strike: num(m.strike) ?? 0,
    delta: num(m.delta) ?? 0,
    iv: num(m.iv) ?? 0,
    quantity: num(m.quantity) ?? 0,
    openDate: str(m.open_date) ?? '',
    openTime: str(m.open_time),
    openPrice: num(m.open_price) ?? 0,
    openCommission: num(m.open_commission) ?? 0,
    strategyId: num(m.strategy_id),
    notes: str(m.notes),
    closeDate: str(m.close_date),
    closeTime: str(m.close_time),
    closePrice: num(m.close_price),
    closeCommission: num(m.close_commission) ?? 0,
    // Prices: a changed last_price is set like the options screen does (the old one becomes prev_price).
    lastPrice: m.last_price === undefined ? undefined : num(m.last_price),
  };
}

/** account_fees: the account form's rules (non-negative amounts) and rounding (money 2 dp, per unit 6 dp). */
function accountFeeValues(m: RowValues): RowValues {
  const issues: Issue[] = [];
  const instrument = str(m.instrument);
  const currency = str(m.currency);
  if (!(FEE_INSTRUMENTS as readonly (string | null)[]).includes(instrument)) {
    issues.push({ path: 'instrument', code: 'invalid', message: 'STOCK or OPTION' });
  }
  if (!(FEE_CURRENCIES as readonly (string | null)[]).includes(currency)) issues.push({ path: 'currency', code: 'invalid', message: 'ILS or USD' });
  const r = feeSetSchema.safeParse({ perUnit: num(m.per_unit), minimum: num(m.minimum) });
  if (!r.success) issues.push(...zodIssues(r.error.issues));
  failIf(toColumnIssuesList(issues));
  const f = r.data!;
  return {
    account_id: num(m.account_id),
    instrument,
    currency,
    per_unit: f.perUnit === null ? null : store6(f.perUnit),
    minimum: f.minimum === null ? null : storeMoney(f.minimum),
  };
}

const TASK_STATUS = z.enum(['OPEN', 'DONE', 'CANCELLED']);

function taskValues(m: RowValues): RowValues {
  const r = taskSchema.safeParse({
    securityId: num(m.security_id),
    accountId: num(m.account_id),
    dueDate: str(m.due_date),
    description: str(m.description),
  });
  const issues: Issue[] = r.success ? [] : zodIssues(r.error.issues);
  const status = str(m.status) ?? 'OPEN';
  if (!TASK_STATUS.safeParse(status).success) issues.push({ path: 'status', code: 'invalid', message: 'OPEN, DONE or CANCELLED' });
  failIf(toColumnIssuesList(issues));
  const t = r.data!;
  return {
    security_id: t.securityId,
    account_id: t.accountId,
    due_date: t.dueDate,
    description: t.description,
    status,
    done_at: status === 'OPEN' ? null : (str(m.done_at) ?? null),
    done_note: str(m.done_note)?.trim() || null,
  };
}

const toColumnIssuesList = (issues: Issue[]): Issue[] => issues.map((i) => ({ ...i, path: i.path ? camelToSnake(i.path.split('.')[0]!) : '' }));

/** Generic write through SQLite constraints, with an optional zod check of the merged row. */
function constraintAdapter(table: string, keyColumn: string, validate?: (m: RowValues) => Issue[]): Adapter {
  const pick = async (env: ServiceEnv, m: RowValues): Promise<RowValues> => {
    const cols = await schemaColumns(env.db, table);
    const out: RowValues = {};
    for (const c of cols) if (m[c.name] !== undefined && !ALWAYS_READ_ONLY.has(c.name)) out[c.name] = m[c.name]!;
    if (keyColumn !== 'id' && m[keyColumn] !== undefined) out[keyColumn] = m[keyColumn]!;
    return out;
  };
  return {
    async insert(env, m) {
      failIf(validate?.(m) ?? []);
      const values = await pick(env, m);
      return write(env, ORIGIN, (ctx) => auditedInsertAny(ctx, table, keyColumn, values));
    },
    async update(env, key, m) {
      failIf(validate?.(m) ?? []);
      const values = await pick(env, m);
      delete values[keyColumn];
      await write(env, ORIGIN, (ctx) => auditedUpdateAny(ctx, table, keyColumn, key, values));
    },
    async remove(env, key) {
      await write(env, ORIGIN, async (ctx) => {
        const impact = await impactIn(ctx.tx, table, key);
        await auditedDeleteAny(ctx, table, keyColumn, key, impact.effects.length ? { cascade: JSON.stringify(impact.effects) } : undefined);
      });
    },
  };
}

const fxRateSchema = z.object({
  rate_date: z.string().refine(isValidDate, 'Invalid date'),
  rate: z.number().positive('Must be greater than zero'),
  source: z.enum(['BOI', 'FRANKFURTER_BOI', 'MANUAL']),
  fetched_at: z.string().min(1, 'Required'),
});
const savedQuerySchema = z.object({ name: z.string().trim().min(1, 'Required'), sql: z.string().trim().min(1, 'Required') });

function settingsIssues(m: RowValues): Issue[] {
  const issues: Issue[] = [];
  const key = str(m.key)?.trim() ?? '';
  if (!key) issues.push({ path: 'key', code: 'required', message: 'Required' });
  if (key === GITHUB_TOKEN_KEY) issues.push({ path: 'key', code: 'secret_setting', message: 'The GitHub token is managed in Settings' });
  const value = str(m.value);
  if (value === null) issues.push({ path: 'value', code: 'required', message: 'Required' });
  else {
    try {
      JSON.parse(value);
    } catch {
      issues.push({ path: 'value', code: 'invalid_json', message: 'Settings values are JSON (text in double quotes)' });
    }
  }
  return issues;
}

const zodCheck = (schema: z.ZodType) => (m: RowValues) => {
  const r = schema.safeParse(m);
  return r.success ? [] : zodIssues(r.error.issues);
};

const settingsAdapter: Adapter = (() => {
  const base = constraintAdapter('settings', 'key', settingsIssues);
  const refuseToken = (key: SqlValue) => {
    if (key === GITHUB_TOKEN_KEY) throw new ValidationError([{ path: 'key', code: 'secret_setting', message: 'The GitHub token is managed in Settings' }]);
  };
  return {
    insert: (env, m, o) => base.insert(env, { ...m, updated_at: null }, o),
    update: async (env, key, m, existing, o) => {
      refuseToken(key);
      if (!same(m.key, key)) throw new ValidationError([{ path: 'key', code: 'read_only_column', message: 'The key of a setting cannot change' }]);
      await base.update(env, key, { ...m, updated_at: null }, existing, o);
    },
    remove: async (env, key, o) => {
      refuseToken(key);
      await base.remove(env, key, o);
    },
  };
})();

const ADAPTERS: Record<string, Adapter> = {
  accounts: {
    insert: (env, m) => createAccount(env, accountDraft(m), ORIGIN),
    update: (env, key, m) => updateAccount(env, Number(key), accountDraft(m), ORIGIN),
    remove: async (env, key) => {
      await deleteAccount(env, Number(key), ORIGIN);
    },
  },
  account_fees: {
    insert: (env, m) => write(env, ORIGIN, (ctx) => auditedInsertAny(ctx, 'account_fees', 'id', accountFeeValues(m))),
    update: (env, key, m) => write(env, ORIGIN, (ctx) => auditedUpdateAny(ctx, 'account_fees', 'id', key, accountFeeValues(m))),
    remove: (env, key, o) => constraintAdapter('account_fees', 'id').remove(env, key, o),
  },
  securities: {
    insert: (env, m) =>
      write(env, ORIGIN, (ctx) => createSecurityIn(ctx, securityDraft(m), { manualPrice: num(m.current_price) })),
    update: (env, key, m, existing) =>
      write(env, ORIGIN, async (ctx: WriteContext) => {
        const id = Number(key);
        await updateSecurityIn(ctx, id, securityDraft(m));
        if (!same(m.current_price, existing.current_price)) {
          const price = num(m.current_price);
          if (price === null) await auditedUpdateAny(ctx, 'securities', 'id', id, { current_price: null });
          else await setManualPriceIn(ctx, id, price);
        }
      }),
    remove: (env, key) => deleteSecurity(env, Number(key), ORIGIN),
  },
  transactions: {
    insert: async (env, m, o) => (await saveTransaction(env, txDraft(m), null, { origin: ORIGIN, force: o.force })).id,
    update: async (env, key, m, _e, o) => {
      await saveTransaction(env, txDraft(m), Number(key), { origin: ORIGIN, force: o.force });
    },
    remove: async (env, key, o) => {
      await deleteTransaction(env, Number(key), { origin: ORIGIN, force: o.force });
    },
  },
  watchlist: {
    insert: (env, m) => createWatchItem(env, watchDraft(m), ORIGIN),
    update: (env, key, m) => updateWatchItem(env, Number(key), watchDraft(m), ORIGIN),
    remove: (env, key) => deleteWatchItem(env, Number(key), ORIGIN),
  },
  tasks: {
    insert: (env, m) => write(env, ORIGIN, (ctx) => auditedInsertAny(ctx, 'tasks', 'id', taskValues(m))),
    update: (env, key, m) => write(env, ORIGIN, (ctx) => auditedUpdateAny(ctx, 'tasks', 'id', key, taskValues(m))),
    remove: (env, key) => deleteTask(env, Number(key), ORIGIN),
  },
  options: {
    insert: (env, m) => createOption(env, optionDraft(m), ORIGIN),
    update: (env, key, m) => updateOption(env, Number(key), optionDraft(m), ORIGIN),
    remove: (env, key) => deleteOption(env, Number(key), ORIGIN),
  },
  option_strategies: {
    insert: async (env, m) => {
      const issues: Issue[] = [];
      const visible = flag(m.visible, 'visible', issues, true);
      failIf(issues);
      const id = await createStrategy(env, strategyDraft(m), ORIGIN);
      if (!visible) await setStrategiesVisible(env, [id], false, ORIGIN);
      return id;
    },
    update: async (env, key, m, existing) => {
      const issues: Issue[] = [];
      const visible = flag(m.visible, 'visible', issues, true);
      failIf(issues);
      const id = Number(key);
      if ((['name', 'notes', 'direction', 'summary', 'legs'] as const).some((c) => !same(m[c], existing[c]))) {
        await updateStrategy(env, id, strategyDraft(m), ORIGIN);
      }
      if (visible !== (Number(existing.visible) !== 0)) await setStrategiesVisible(env, [id], visible, ORIGIN);
    },
    remove: async (env, key) => {
      await deleteStrategy(env, Number(key), ORIGIN);
    },
  },
  settings: settingsAdapter,
  fx_rates: constraintAdapter('fx_rates', 'id', zodCheck(fxRateSchema)),
  saved_queries: constraintAdapter('saved_queries', 'id', zodCheck(savedQuerySchema)),
};

const adapterOf = (info: TableInfo & { keyColumn: string }): Adapter => ADAPTERS[info.name] ?? constraintAdapter(info.name, info.keyColumn);

async function afterWrite(env: ServiceEnv): Promise<void> {
  // Caches follow every Data-area change (§11.1); cheap for one owner's data.
  await write(env, ORIGIN, (ctx) => rebuildDerived(ctx.tx));
}

/** Adds a row (Edit mode). Returns its key. */
export async function insertTableRow(env: ServiceEnv, table: string, values: DataValues, opts: DataWriteOptions = {}): Promise<SqlValue> {
  const info = await editableInfo(env, table);
  const c = coerce(info, values);
  failIf([...c.issues, ...readOnlyIssues(info, c.values, undefined)]);
  const key = await guard(() => adapterOf(info).insert(env, c.values, opts));
  await afterWrite(env);
  return key;
}

/** Changes a row (Edit mode). Only the given columns change; the rest keep their stored values. */
export async function updateTableRow(
  env: ServiceEnv,
  table: string,
  key: SqlValue,
  values: DataValues,
  opts: DataWriteOptions = {},
): Promise<void> {
  const info = await editableInfo(env, table);
  if (table === 'settings' && key === GITHUB_TOKEN_KEY) {
    throw new ValidationError([{ path: 'key', code: 'secret_setting', message: 'The GitHub token is managed in Settings' }]);
  }
  const existing = await getRowAny(env.db, table, info.keyColumn, key);
  if (!existing) throw new ValidationError([{ path: '', code: 'not_found', message: `${table} row ${String(key)} not found` }]);
  const c = coerce(info, values);
  failIf([...c.issues, ...readOnlyIssues(info, c.values, existing)]);
  await guard(() => adapterOf(info).update(env, key, { ...existing, ...c.values }, existing, opts));
  await afterWrite(env);
}

/**
 * The values a duplicate starts from: the row without its id and timestamps (settings: without
 * key). The token setting cannot be duplicated (its value would be copied under another key), and
 * any other value containing the token comes back masked.
 */
export async function duplicateDraft(env: ServiceEnv, table: string, key: SqlValue): Promise<RowValues> {
  const info = await editableInfo(env, table);
  if (table === 'settings' && key === GITHUB_TOKEN_KEY) {
    throw new ValidationError([{ path: 'key', code: 'secret_setting', message: 'The GitHub token is managed in Settings' }]);
  }
  const found = await getRowAny(env.db, table, info.keyColumn, key);
  if (!found) throw new ValidationError([{ path: '', code: 'not_found', message: `${table} row ${String(key)} not found` }]);
  const existing = maskTokenRow(table, found, await tokenOf(env.db));
  const out: RowValues = {};
  for (const c of info.columns) {
    if (c.readOnly || c.name === info.keyColumn) continue;
    out[c.name] = existing[c.name] ?? null;
  }
  return out;
}

/** Inserts a copy of a row, with `overrides` applied (e.g. a new name where names are unique). */
export async function duplicateTableRow(
  env: ServiceEnv,
  table: string,
  key: SqlValue,
  overrides: DataValues = {},
  opts: DataWriteOptions = {},
): Promise<SqlValue> {
  return insertTableRow(env, table, { ...(await duplicateDraft(env, table, key)), ...overrides }, opts);
}

/** Deletes a row (Edit mode) after the UI showed deleteImpact. Returns what the delete touched. */
export async function deleteTableRow(env: ServiceEnv, table: string, key: SqlValue, opts: DataWriteOptions = {}): Promise<DeleteImpact> {
  const info = await editableInfo(env, table);
  if (table === 'settings' && key === GITHUB_TOKEN_KEY) {
    throw new ValidationError([{ path: 'key', code: 'secret_setting', message: 'The GitHub token is managed in Settings' }]);
  }
  if (!(await getRowAny(env.db, table, info.keyColumn, key))) {
    throw new ValidationError([{ path: '', code: 'not_found', message: `${table} row ${String(key)} not found` }]);
  }
  const impact = await impactIn(env.db, table, key);
  await guard(() => adapterOf(info).remove(env, key, opts));
  await afterWrite(env);
  return impact;
}
