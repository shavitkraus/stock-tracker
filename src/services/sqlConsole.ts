// SQL console (spec §11.2): runs one statement, read-only by default; saved queries; schema panel.
// The statement checks themselves live in db/console.ts (SQLite authorizer + stmt_readonly).
import type { ConsoleMode, ConsoleRequest, ConsoleResult, SnapshotInfo, SqlValue } from '../db/protocol';
import { GITHUB_TOKEN_KEY, MASK } from '../db/protocol';
import { writeAudit } from '../db/repositories/audit';
import {
  auditedDeleteAny,
  auditedInsertAny,
  auditedUpdateAny,
  getRowAny,
  schemaColumns,
  schemaForeignKeys,
  schemaIndexes,
  schemaObjects,
  type SchemaColumn,
  type SchemaForeignKey,
  type SchemaIndex,
} from '../db/repositories/tables';
import { decodeTokenSetting } from '../db/secrets';
import { nowIso, ValidationError, write, type ServiceEnv } from './core';
import { rebuildDerived } from './derived';
import { getSetting, setSetting } from './settings';

export interface ConsoleRunResult extends ConsoleResult {
  /** The snapshot taken before a write statement (null for reads, or when the engine keeps none). */
  snapshot: SnapshotInfo | null;
}

/**
 * Runs one statement. Read mode: exactly one read-only statement. Write mode: also a single
 * INSERT / UPDATE / DELETE; before it the database is snapshotted (reason "sql-console"), the
 * statement runs in a transaction together with an audit_log entry (origin SQL_CONSOLE, the
 * statement in after_json with the number of rows changed) and the rebuild of the derived caches.
 * Refusals throw DbError with code console.* (see db/protocol.ts).
 *
 * The snapshot is dropped again when the statement fails (rolled back) or changes no row, so
 * pointless console snapshots do not crowd out older ones; a statement that changed nothing also
 * writes no audit entry (it does not make a backup due).
 */
export async function runConsole(env: ServiceEnv, req: ConsoleRequest): Promise<ConsoleRunResult> {
  const inspection = await env.db.consoleInspect(req.sql, req.mode);
  if (inspection.readonly) return { ...(await env.db.console(req)), snapshot: null };
  const snapshot = await env.db.snapshot('sql-console');
  const drop = async () => {
    if (snapshot) await env.db.dropSnapshot(snapshot.name).catch(() => undefined);
  };
  const now = nowIso(env);
  let result: ConsoleResult;
  try {
    result = await env.db.transaction(async (tx) => {
      const r = await tx.console(req);
      if (r.changes === 0) return r;
      const token = decodeTokenSetting((await tx.exec('SELECT value FROM settings WHERE key = ?', [GITHUB_TOKEN_KEY]))[0]?.value);
      const masked = (s: string) => (token && s.includes(token) ? s.split(token).join(MASK) : s);
      await writeAudit({ tx, origin: 'SQL_CONSOLE', now }, r.writtenTables.join(',') || 'sql', null, 'BULK', undefined, {
        sql: masked(req.sql),
        params: req.params?.length ? masked(JSON.stringify(req.params.map(jsonSafe))) : null,
        changes: r.changes,
        tables: r.writtenTables.join(','),
      });
      await rebuildDerived(tx);
      return r;
    });
  } catch (err) {
    await drop();
    throw err;
  }
  if (result.changes === 0) {
    await drop();
    return { ...result, snapshot: null };
  }
  return { ...result, snapshot };
}

const jsonSafe = (v: SqlValue) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? `<${v.byteLength} bytes>` : v);

/** Checks a statement without running it (e.g. to warn before a write). */
export function inspectConsole(env: ServiceEnv, sql: string, mode: ConsoleMode) {
  return env.db.consoleInspect(sql, mode);
}

// ---------------------------------------------------------------- saved queries

export interface SavedQuery {
  id: number;
  name: string;
  sql: string;
  createdAt: string;
}

/** Setting that records that the starter set was added once (deleted starters stay deleted). */
export const STARTER_SEEDED_KEY = 'sqlConsole.starterSeeded';

/** Starter set of §11.2. Every query passes read-only mode. */
export const STARTER_QUERIES: readonly { name: string; sql: string }[] = [
  {
    name: 'Cash per account',
    sql: `SELECT account_name, currency, balance
FROM v_cash
WHERE is_active = 1
ORDER BY account_name, currency`,
  },
  {
    name: 'Holdings with value',
    sql: `SELECT account_name, ticker, security_name, quantity, avg_cost, current_price, money_currency,
       purchase_cost, market_value, profit_loss, profit_loss_pct
FROM v_holdings
ORDER BY account_name, ticker`,
  },
  {
    name: 'Transactions per month',
    sql: `SELECT strftime('%Y-%m', trade_date) AS month, type, COUNT(*) AS transactions, ROUND(SUM(amount), 2) AS amount
FROM transactions
GROUP BY month, type
ORDER BY month DESC, type`,
  },
  {
    name: 'Realised P/L by security',
    sql: `-- Average cost of all buys in the account; fees excluded. Approximate when buys follow sells
-- (the Reports screen has the exact FIFO figures).
WITH trades AS (
  SELECT a.name AS account_name, s.ticker, s.name AS security_name, t.currency, t.type, t.quantity, t.amount
  FROM transactions t
  JOIN accounts a ON a.id = t.account_id
  JOIN securities s ON s.id = t.security_id
  WHERE t.type IN ('BUY', 'SELL')
), totals AS (
  SELECT account_name, ticker, security_name, currency,
         SUM(CASE WHEN type = 'BUY' THEN quantity END) AS bought_qty,
         SUM(CASE WHEN type = 'BUY' THEN amount END) AS bought_amount,
         SUM(CASE WHEN type = 'SELL' THEN quantity END) AS sold_qty,
         SUM(CASE WHEN type = 'SELL' THEN amount END) AS proceeds
  FROM trades
  GROUP BY account_name, ticker, security_name, currency
)
SELECT account_name, ticker, security_name, currency, sold_qty,
       ROUND(proceeds, 2) AS proceeds,
       ROUND(sold_qty * bought_amount / bought_qty, 2) AS cost_of_sold,
       ROUND(proceeds - sold_qty * bought_amount / bought_qty, 2) AS realised_pl
FROM totals
WHERE sold_qty > 0 AND bought_qty > 0
ORDER BY account_name, ticker`,
  },
  {
    name: 'Commissions per year',
    sql: `SELECT year, currency, ROUND(SUM(commission), 2) AS commission, ROUND(SUM(other_fee), 2) AS other_fees
FROM (
  SELECT strftime('%Y', trade_date) AS year, currency, commission, other_fee FROM transactions
  UNION ALL
  SELECT strftime('%Y', open_date), 'USD', open_commission + close_commission, 0 FROM options
)
GROUP BY year, currency
HAVING SUM(commission) <> 0 OR SUM(other_fee) <> 0
ORDER BY year DESC, currency`,
  },
];

const savedFrom = (r: Record<string, SqlValue>): SavedQuery => ({
  id: Number(r.id),
  name: String(r.name),
  sql: String(r.sql),
  createdAt: String(r.created_at),
});

/** By name. */
export async function listSavedQueries(env: ServiceEnv): Promise<SavedQuery[]> {
  return (await env.db.exec('SELECT * FROM saved_queries ORDER BY name COLLATE NOCASE')).map(savedFrom);
}

function checkDraft(draft: { name: string; sql: string }): { name: string; sql: string } {
  const name = draft.name.trim();
  const sql = draft.sql.trim();
  const issues = [
    ...(name ? [] : [{ path: 'name', code: 'required', message: 'Required' }]),
    ...(sql ? [] : [{ path: 'sql', code: 'required', message: 'Required' }]),
  ];
  if (issues.length) throw new ValidationError(issues);
  return { name, sql };
}

async function assertUniqueName(env: ServiceEnv, name: string, exceptId?: number) {
  const rows = await env.db.exec('SELECT id FROM saved_queries WHERE name = ? AND id IS NOT ?', [name, exceptId ?? null]);
  if (rows.length) throw new ValidationError([{ path: 'name', code: 'duplicate', message: 'A saved query with this name exists' }]);
}

/** Saves a new query (audited, origin SQL_CONSOLE). Returns its id. */
export async function createSavedQuery(env: ServiceEnv, draft: { name: string; sql: string }): Promise<number> {
  const q = checkDraft(draft);
  await assertUniqueName(env, q.name);
  return Number(await write(env, 'SQL_CONSOLE', (ctx) => auditedInsertAny(ctx, 'saved_queries', 'id', { name: q.name, sql: q.sql })));
}

export async function updateSavedQuery(env: ServiceEnv, id: number, draft: { name: string; sql: string }): Promise<void> {
  const q = checkDraft(draft);
  await assertUniqueName(env, q.name, id);
  await write(env, 'SQL_CONSOLE', async (ctx) => {
    if (!(await getRowAny(ctx.tx, 'saved_queries', 'id', id))) throw new ValidationError([{ path: '', code: 'not_found', message: 'Saved query not found' }]);
    await auditedUpdateAny(ctx, 'saved_queries', 'id', id, { name: q.name, sql: q.sql });
  });
}

export async function deleteSavedQuery(env: ServiceEnv, id: number): Promise<void> {
  await write(env, 'SQL_CONSOLE', async (ctx) => {
    if (!(await getRowAny(ctx.tx, 'saved_queries', 'id', id))) throw new ValidationError([{ path: '', code: 'not_found', message: 'Saved query not found' }]);
    await auditedDeleteAny(ctx, 'saved_queries', 'id', id);
  });
}

/**
 * Adds the starter set once (call when the console opens). Names already taken are skipped, and
 * after the first run nothing is added again, so deleted starters stay deleted. Returns how many
 * were added.
 *
 * Seeding is app-provided content, not an owner change: the rows are inserted WITHOUT audit
 * entries (like settings), so opening the console never makes a backup due (backupStatus judges
 * changes by audit_log). Later edits of these queries are audited as usual.
 */
export async function seedStarterQueries(env: ServiceEnv): Promise<number> {
  if (await getSetting<boolean>(env.db, STARTER_SEEDED_KEY)) return 0;
  const now = nowIso(env);
  return env.db.transaction(async (tx) => {
    if (await getSetting<boolean>(tx, STARTER_SEEDED_KEY)) return 0;
    let added = 0;
    for (const q of STARTER_QUERIES) {
      if ((await tx.exec('SELECT 1 FROM saved_queries WHERE name = ?', [q.name])).length) continue;
      await tx.exec('INSERT INTO saved_queries (name, sql, created_at) VALUES (?, ?, ?)', [q.name, q.sql, now]);
      added++;
    }
    await setSetting(tx, STARTER_SEEDED_KEY, true, now);
    return added;
  });
}

// ---------------------------------------------------------------- schema panel

export interface SchemaTable {
  name: string;
  type: 'table' | 'view';
  columns: SchemaColumn[];
  indexes: SchemaIndex[];
  foreignKeys: SchemaForeignKey[];
  /** CREATE statement as stored by SQLite. */
  sql: string | null;
}

/** Tables (then views) with columns, types, indexes and foreign keys, by name. */
export async function schemaInfo(env: ServiceEnv): Promise<SchemaTable[]> {
  const out: SchemaTable[] = [];
  for (const o of await schemaObjects(env.db)) {
    out.push({
      name: o.name,
      type: o.type,
      columns: await schemaColumns(env.db, o.name),
      indexes: o.type === 'table' ? await schemaIndexes(env.db, o.name) : [],
      foreignKeys: o.type === 'table' ? await schemaForeignKeys(env.db, o.name) : [],
      sql: o.sql,
    });
  }
  return out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'table' ? -1 : 1));
}
