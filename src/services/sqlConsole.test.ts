// SQL console service (spec §11.2, §20.18): modes, snapshot + audit + rebuild on writes, saved queries, schema.
import { beforeEach, describe, expect, it } from 'vitest';
import type { DbClient } from '../db/client';
import { DbError } from '../db/protocol';
import { openMemoryDb } from '../db/testing/memoryDb';
import { createAccount } from './accounts';
import { ValidationError, type ServiceEnv } from './core';
import { createSecurity } from './securities';
import {
  createSavedQuery,
  deleteSavedQuery,
  listSavedQueries,
  runConsole,
  schemaInfo,
  seedStarterQueries,
  STARTER_QUERIES,
  updateSavedQuery,
} from './sqlConsole';
import { saveTransaction } from './transactions';

const TOKEN = 'github_pat_CONSOLE_secret_7';
let db: DbClient;
let env: ServiceEnv;

beforeEach(async () => {
  db = await openMemoryDb({ clock: () => new Date('2026-12-06T08:00:00Z') });
  env = { db, clock: () => new Date('2026-12-06T08:00:00Z') };
  await db.exec('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)', ['github.token', JSON.stringify(TOKEN), 'x']);
});

async function setup() {
  const acc = await createAccount(env, { name: 'Main' });
  const sec = await createSecurity(env, { name: 'Nvidia', ticker: 'NVDA', exchange: 'NASDAQ', currency: 'USD', securityType: 'STOCK' });
  await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-01', type: 'DEPOSIT', currency: 'USD', amount: 5000 });
  await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-02', type: 'BUY', securityId: sec, quantity: 10, price: 100, commission: 2 });
  await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-20', type: 'SELL', securityId: sec, quantity: 4, price: 120, commission: 2 });
  return { acc, sec };
}

const consoleAudit = () => db.exec("SELECT * FROM audit_log WHERE origin = 'SQL_CONSOLE' AND table_name <> 'saved_queries' ORDER BY id");
const errCode = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(DbError);
  return (e as DbError).code;
};

describe('runConsole', () => {
  it('read mode: rows and columns, no snapshot, no audit', async () => {
    await setup();
    const r = await runConsole(env, { sql: 'SELECT ticker, quantity FROM v_holdings', mode: 'read' });
    expect(r.rows).toEqual([['NVDA', 6]]);
    expect(r.snapshot).toBeNull();
    expect(await db.listSnapshots()).toEqual([]);
    expect(await consoleAudit()).toEqual([]);
  });

  it('§20.18 rejects DELETE in read-only mode', async () => {
    await setup();
    expect(await errCode(runConsole(env, { sql: 'DELETE FROM transactions', mode: 'read' }))).toBe('console.read_only');
    expect((await db.exec('SELECT COUNT(*) AS n FROM transactions'))[0]!.n).toBe(3);
  });

  it('write mode: snapshot first, audit with origin SQL_CONSOLE, derived caches rebuilt', async () => {
    const { acc } = await setup();
    const r = await runConsole(env, { sql: "UPDATE transactions SET quantity = 7 WHERE type = 'BUY'", mode: 'write' });
    expect([r.changes, r.readonly, r.writtenTables]).toEqual([1, false, ['transactions']]);
    expect(r.snapshot).toMatchObject({ reason: 'sql-console' });
    expect((await db.listSnapshots()).map((s) => s.reason)).toEqual(['sql-console']);
    const audit = await consoleAudit();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ origin: 'SQL_CONSOLE', table_name: 'transactions', action: 'BULK', row_id: null });
    expect(JSON.parse(String(audit[0]!.after_json))).toMatchObject({ sql: "UPDATE transactions SET quantity = 7 WHERE type = 'BUY'", changes: 1 });
    // holdings_cache follows the raw edit: 7 bought − 4 sold.
    expect((await db.exec('SELECT quantity FROM holdings_cache WHERE account_id = ?', [acc]))[0]!.quantity).toBe(3);
  });

  it('write mode refuses DDL before taking a snapshot', async () => {
    await setup();
    expect(await errCode(runConsole(env, { sql: 'DROP TABLE accounts', mode: 'write' }))).toBe('console.not_allowed');
    expect(await errCode(runConsole(env, { sql: 'ALTER TABLE accounts ADD COLUMN x', mode: 'write' }))).toBe('console.not_allowed');
    expect(await db.listSnapshots()).toEqual([]);
    expect(await consoleAudit()).toEqual([]);
  });

  it('a SELECT in write mode runs as a read', async () => {
    await setup();
    const r = await runConsole(env, { sql: 'SELECT COUNT(*) AS n FROM accounts', mode: 'write' });
    expect([r.rows, r.snapshot]).toEqual([[[1]], null]);
  });

  it('keeps the token out of results and the audit log', async () => {
    await setup();
    const r = await runConsole(env, { sql: "SELECT * FROM settings WHERE key LIKE 'github%'", mode: 'read' });
    expect(r.rows).toEqual([['github.token', null, 'x']]); // value reads as NULL
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    await runConsole(env, { sql: 'UPDATE accounts SET notes = ?', params: [TOKEN], mode: 'write' });
    const audit = JSON.stringify(await db.exec('SELECT * FROM audit_log'));
    expect(audit).not.toContain(TOKEN);
    const notes = await runConsole(env, { sql: 'SELECT notes FROM accounts', mode: 'read' });
    expect(JSON.stringify(notes)).not.toContain(TOKEN);
  });

  it('keeps the last 5 snapshots', async () => {
    await setup();
    for (let i = 0; i < 7; i++) await runConsole(env, { sql: `UPDATE accounts SET notes = '${i}'`, mode: 'write' });
    expect(await db.listSnapshots()).toHaveLength(5);
  });

  it('drops the snapshot when the write fails or changes no row (and writes no audit then)', async () => {
    await setup();
    expect(await errCode(runConsole(env, { sql: "INSERT INTO accounts (name, created_at, updated_at) VALUES ('Main', 'x', 'x')", mode: 'write' }))).toBe(
      'console.runtime',
    );
    expect(await db.listSnapshots()).toEqual([]);
    const none = await runConsole(env, { sql: 'UPDATE accounts SET notes = 1 WHERE id = -1', mode: 'write' });
    expect([none.changes, none.snapshot]).toEqual([0, null]);
    expect(await db.listSnapshots()).toEqual([]);
    expect(await consoleAudit()).toEqual([]);
  });

  it('console snapshots never push out the newest pre-restore / pre-migration snapshot', async () => {
    await setup();
    await db.snapshot('pre-migration');
    await db.snapshot('pre-restore');
    for (let i = 0; i < 8; i++) await runConsole(env, { sql: `UPDATE accounts SET notes = '${i}'`, mode: 'write' });
    const reasons = (await db.listSnapshots()).map((s) => s.reason);
    expect(reasons).toHaveLength(5);
    expect(reasons).toContain('pre-migration');
    expect(reasons).toContain('pre-restore');
    expect(reasons.filter((r) => r === 'sql-console')).toHaveLength(3);
  });

  it('snapshot sizes come from the name (no snapshot is read to list them)', async () => {
    await setup();
    const r = await runConsole(env, { sql: "UPDATE accounts SET notes = 'x'", mode: 'write' });
    expect(r.snapshot!.sizeBytes).toBeGreaterThan(0);
    expect(r.snapshot!.name).toMatch(new RegExp(`_sql-console_${r.snapshot!.sizeBytes}\\.sqlite$`));
    expect((await db.listSnapshots())[0]).toEqual(r.snapshot);
  });
});

describe('saved queries', () => {
  it('seeds the starter set once; every starter runs in read-only mode', async () => {
    await setup();
    expect(await seedStarterQueries(env)).toBe(5);
    expect(await seedStarterQueries(env)).toBe(0);
    // App-provided content: no audit rows, so seeding never makes a backup due.
    expect(await db.exec("SELECT * FROM audit_log WHERE table_name = 'saved_queries'")).toEqual([]);
    const saved = await listSavedQueries(env);
    expect(saved.map((q) => q.name).sort()).toEqual(STARTER_QUERIES.map((q) => q.name).sort());
    await deleteSavedQuery(env, saved[0]!.id);
    expect(await seedStarterQueries(env)).toBe(0); // deleted starters stay deleted
    for (const q of STARTER_QUERIES) {
      const r = await runConsole(env, { sql: q.sql, mode: 'read' });
      expect([q.name, r.columns.length > 0]).toEqual([q.name, true]);
    }
    const pl = await runConsole(env, { sql: STARTER_QUERIES.find((q) => q.name === 'Realised P/L by security')!.sql, mode: 'read' });
    // 4 sold at 120 (480) against an average cost of 100 → 80.
    expect(pl.rows[0]!.slice(-3)).toEqual([480, 400, 80]);
    const cash = await runConsole(env, { sql: STARTER_QUERIES[0]!.sql, mode: 'read' });
    expect(cash.rows).toContainEqual(['Main', 'USD', 4476]);
  });

  it('create, rename, delete; names are unique; audited', async () => {
    const id = await createSavedQuery(env, { name: ' Mine ', sql: 'SELECT 1 ' });
    expect(await listSavedQueries(env)).toEqual([{ id, name: 'Mine', sql: 'SELECT 1', createdAt: '2026-12-06T08:00:00.000Z' }]);
    await expect(createSavedQuery(env, { name: 'Mine', sql: 'SELECT 2' })).rejects.toBeInstanceOf(ValidationError);
    await expect(createSavedQuery(env, { name: '', sql: '' })).rejects.toBeInstanceOf(ValidationError);
    await updateSavedQuery(env, id, { name: 'Renamed', sql: 'SELECT 2' });
    expect((await listSavedQueries(env))[0]).toMatchObject({ name: 'Renamed', sql: 'SELECT 2' });
    await deleteSavedQuery(env, id);
    expect(await listSavedQueries(env)).toEqual([]);
    const audit = await db.exec("SELECT action FROM audit_log WHERE table_name = 'saved_queries' ORDER BY id");
    expect(audit.map((a) => a.action)).toEqual(['INSERT', 'UPDATE', 'DELETE']);
  });
});

describe('schema panel', () => {
  it('lists tables then views with columns, types and indexes', async () => {
    const schema = await schemaInfo(env);
    const tx = schema.find((t) => t.name === 'transactions')!;
    expect(tx.columns.find((c) => c.name === 'trade_date')).toMatchObject({ type: 'TEXT', notNull: true });
    expect(tx.indexes.find((i) => i.name === 'ix_tx_account_date')).toMatchObject({
      unique: false,
      columns: ['account_id', 'trade_date', 'trade_time', 'id'],
    });
    expect(tx.indexes.find((i) => i.name === 'ix_tx_source_hash')!.partial).toBe(true);
    expect(schema.find((t) => t.name === 'securities')!.indexes.some((i) => i.unique && i.columns.join() === 'ticker,exchange')).toBe(true);
    expect(schema.findIndex((t) => t.type === 'view')).toBeGreaterThan(schema.findIndex((t) => t.name === 'transactions'));
    expect(schema.find((t) => t.name === 'v_holdings')!.columns.map((c) => c.name)).toContain('market_value');
  });
});
