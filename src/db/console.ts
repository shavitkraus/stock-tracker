// SQL console statement checking and execution (spec §11.2). Shared by the browser worker and
// the in-memory test database, so the same rules are tested as run.
//
// Enforcement is done by SQLite itself, not by looking at the text:
// - an authorizer (sqlite3_set_authorizer) is installed while the statement is compiled:
//   * reading (SQLITE_READ) only from the app's own tables and views (as listed in sqlite_schema)
//     plus sqlite_schema / sqlite_master and the value-only functions json_each / json_tree. Every
//     other virtual or eponymous table is denied — sqlite_dbpage and dbstat would expose raw
//     database pages (including deleted bytes), bytecode / tables_used / sqlite_stmt internals;
//   * settings.value always reads as NULL (SQLITE_IGNORE), so the GitHub token can be neither
//     selected, transformed (hex, substr), compared (WHERE value LIKE …) nor copied elsewhere;
//   * PRAGMA only table_info / table_xinfo / index_list / index_info / index_xinfo / foreign_key_list;
//   * INSERT / UPDATE / DELETE only in write mode, never on settings, audit_log or sqlite_*;
//   * everything else (DDL, ATTACH / DETACH, BEGIN / COMMIT / SAVEPOINT, ANALYZE, REINDEX,
//     virtual-table creation) is denied, so the statement fails to compile;
// - in read mode sqlite3_stmt_readonly() must also say the statement is read-only, so a read never
//   writes anything;
// - SQLite reports where the first statement ends (sqlite3_sql); anything after it except
//   whitespace, semicolons and comments is refused (one statement per run);
// - a write needs an open transaction (the service opens it; see services/sqlConsole.ts).
// Cells that contain the token's text anyway (e.g. pasted into notes) are masked in the result.
import type { Database, Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import { execOn } from './executor';
import { decodeTokenSetting, maskTokenValue } from './secrets';
import {
  CONSOLE_MAX_ROWS,
  DbError,
  GITHUB_TOKEN_KEY,
  type ConsoleColumn,
  type ConsoleInspection,
  type ConsoleMode,
  type ConsoleRequest,
  type ConsoleResult,
  type SqlValue,
} from './protocol';

/** PRAGMAs that only describe the schema. */
export const ALLOWED_PRAGMAS = new Set(['table_info', 'table_xinfo', 'index_list', 'index_info', 'index_xinfo', 'foreign_key_list']);

/** Readable besides the app's own tables and views: the schema table and functions over values. */
const ALWAYS_READABLE = new Set(['sqlite_schema', 'sqlite_master', 'json_each', 'json_tree']);

/** Tables no console statement may write to (settings: the token lives there; the Data area edits settings). */
const isProtectedTable = (name: string) => {
  const n = name.toLowerCase();
  return n === 'audit_log' || n === 'settings' || n.startsWith('sqlite_');
};

interface AuthState {
  mode: ConsoleMode;
  readable: Set<string>;
  denied: string | null;
  writtenTables: Set<string>;
}

/** The app's own tables and views (lower case), the only data a console statement may read. */
function readableNames(db: Database): Set<string> {
  const names = execOn(db, "SELECT name FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").map((r) =>
    String(r.name).toLowerCase(),
  );
  return new Set([...names, ...ALWAYS_READABLE]);
}

function authorize(sqlite3: Sqlite3Static, state: AuthState, code: number, arg1: string | 0, arg2: string | 0, dbName: string | 0): number {
  const c = sqlite3.capi;
  const deny = (why: string) => {
    state.denied ??= why;
    return c.SQLITE_DENY;
  };
  switch (code) {
    case c.SQLITE_READ: {
      const table = typeof arg1 === 'string' ? arg1.toLowerCase() : '';
      if (dbName && dbName !== 'main') return deny(`reading ${dbName}.${table}`);
      if (!state.readable.has(table)) return deny(`reading ${table || 'an internal table'}`);
      if (table === 'settings' && typeof arg2 === 'string' && arg2.toLowerCase() === 'value') return c.SQLITE_IGNORE;
      return c.SQLITE_OK;
    }
    case c.SQLITE_SELECT:
    case c.SQLITE_FUNCTION:
    case c.SQLITE_RECURSIVE:
      return c.SQLITE_OK;
    case c.SQLITE_PRAGMA:
      return typeof arg1 === 'string' && ALLOWED_PRAGMAS.has(arg1.toLowerCase()) ? c.SQLITE_OK : deny(`PRAGMA ${arg1 || ''}`.trim());
    case c.SQLITE_INSERT:
    case c.SQLITE_UPDATE:
    case c.SQLITE_DELETE: {
      const table = typeof arg1 === 'string' ? arg1 : '';
      const verb = code === c.SQLITE_INSERT ? 'INSERT' : code === c.SQLITE_UPDATE ? 'UPDATE' : 'DELETE';
      if (state.mode !== 'write') return deny(verb);
      if (isProtectedTable(table)) return deny(`${verb} on ${table}`);
      state.writtenTables.add(table);
      return c.SQLITE_OK;
    }
    default:
      // DDL, ATTACH / DETACH, transactions and savepoints, ANALYZE, REINDEX, virtual tables, ...
      return deny(`operation ${code}`);
  }
}

/** Removes whitespace, semicolons and comments; what remains is a further statement. */
export function remainderAfterStatement(tail: string): string {
  let rest = tail;
  for (;;) {
    const before = rest;
    rest = rest.replace(/^[\s;]+/, '');
    if (rest.startsWith('--')) {
      const nl = rest.indexOf('\n');
      rest = nl < 0 ? '' : rest.slice(nl + 1);
    } else if (rest.startsWith('/*')) {
      const end = rest.indexOf('*/', 2);
      rest = end < 0 ? '' : rest.slice(end + 2);
    }
    if (rest === before) return rest;
  }
}

type Stmt = ReturnType<Database['prepare']>;

interface Checked {
  stmt: Stmt;
  inspection: ConsoleInspection;
  /** Finalizes the statement, then removes the authorizer. */
  release(): void;
}

/**
 * Compiles one statement under the authorizer. The authorizer STAYS installed until release():
 * sqlite3_set_authorizer() expires every prepared statement, and an expired statement is silently
 * recompiled on its first step — without the authorizer, the SQLITE_IGNORE on settings.value
 * would be lost. So the caller steps the statement and only then calls release(); nothing else
 * may run on the connection in between.
 */
function prepareChecked(sqlite3: Sqlite3Static, db: Database, sql: string, mode: ConsoleMode): Checked {
  if (remainderAfterStatement(sql) === '') throw new DbError('console.empty', 'Nothing to run');
  const state: AuthState = { mode, readable: readableNames(db), denied: null, writtenTables: new Set() };
  const capi = sqlite3.capi;
  const removeAuthorizer = () => capi.sqlite3_set_authorizer(db, null as unknown as Parameters<typeof capi.sqlite3_set_authorizer>[1], 0);
  let stmt: Stmt;
  capi.sqlite3_set_authorizer(db, (_p, code, a1, a2, a3) => authorize(sqlite3, state, code, a1, a2, a3), 0);
  try {
    stmt = db.prepare(sql);
  } catch (err) {
    removeAuthorizer();
    if (state.denied) {
      throw new DbError(
        mode === 'read' ? 'console.read_only' : 'console.not_allowed',
        mode === 'read'
          ? `Read-only mode accepts a single SELECT, WITH … SELECT or schema PRAGMA on the app's tables (refused: ${state.denied})`
          : `Not allowed in the SQL console: ${state.denied}. DDL, transactions, ATTACH, internal tables and writes to settings / audit_log are refused`,
      );
    }
    throw new DbError('console.syntax', err instanceof Error ? err.message : String(err));
  }
  const release = () => {
    try {
      stmt.finalize();
    } finally {
      removeAuthorizer();
    }
  };
  try {
    const first = capi.sqlite3_sql(stmt) ?? '';
    const tail = sql.startsWith(first) ? sql.slice(first.length) : null;
    if (tail === null || remainderAfterStatement(tail) !== '') {
      throw new DbError('console.multiple_statements', 'Run one statement at a time');
    }
    const readonly = capi.sqlite3_stmt_readonly(stmt) !== 0;
    if (mode === 'read' && !readonly) {
      throw new DbError('console.read_only', 'Read-only mode accepts a single SELECT, WITH … SELECT or schema PRAGMA');
    }
    return { stmt, inspection: { readonly, writtenTables: [...state.writtenTables] }, release };
  } catch (err) {
    release();
    throw err;
  }
}

/** Checks a statement without running it (the service decides on a snapshot from this). */
export function inspectConsoleStatement(sqlite3: Sqlite3Static, db: Database, sql: string, mode: ConsoleMode): ConsoleInspection {
  const { inspection, release } = prepareChecked(sqlite3, db, sql, mode);
  release();
  return inspection;
}

/** The current token value (the JSON-decoded setting), or null. */
export function readToken(db: Database): string | null {
  return decodeTokenSetting(execOn(db, 'SELECT value FROM settings WHERE key = ?', [GITHUB_TOKEN_KEY])[0]?.value);
}

/**
 * Runs one console statement. Read-only statements may run anywhere and never write; a write
 * statement must run inside an open transaction (the caller commits or rolls back, writes the
 * audit entry and rebuilds the derived caches).
 */
export function runConsoleStatement(sqlite3: Sqlite3Static, db: Database, req: ConsoleRequest): ConsoleResult {
  const started = performance.now();
  const capi = sqlite3.capi;
  const maxRows = Math.max(0, Math.floor(req.maxRows ?? CONSOLE_MAX_ROWS));
  const token = readToken(db);
  const inTransaction = capi.sqlite3_get_autocommit(db) === 0;

  const { stmt, inspection, release } = prepareChecked(sqlite3, db, req.sql, req.mode);
  try {
    if (!inspection.readonly && !inTransaction) {
      throw new DbError('console.no_transaction', 'A write statement must run inside a transaction');
    }
    const params = req.params ?? [];
    if (params.length !== stmt.parameterCount) {
      throw new DbError('console.params', `The statement has ${stmt.parameterCount} parameter(s), ${params.length} given`);
    }
    if (params.length) stmt.bind(params);
    const columns: ConsoleColumn[] = [];
    for (let i = 0; i < stmt.columnCount; i++) {
      columns.push({ name: stmt.getColumnName(i), declaredType: capi.sqlite3_column_decltype(stmt, i) ?? null });
    }
    const rows: SqlValue[][] = [];
    let rowCount = 0;
    try {
      while (stmt.step()) {
        rowCount++;
        if (rows.length < maxRows) rows.push((stmt.get([]) as SqlValue[]).map((v) => maskTokenValue(v, token)));
      }
    } catch (err) {
      throw new DbError('console.runtime', err instanceof Error ? err.message : String(err));
    }
    return {
      ...inspection,
      columns,
      rows,
      rowCount,
      truncated: rowCount > rows.length,
      changes: inspection.readonly ? 0 : db.changes(),
      elapsedMs: Math.round((performance.now() - started) * 10) / 10,
    };
  } finally {
    release();
  }
}
