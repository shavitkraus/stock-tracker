// SQL console enforcement (spec §11.2, §20.18) against the same checks the browser worker runs.
import { beforeEach, describe, expect, it } from 'vitest';
import type { DbClient } from './client';
import { remainderAfterStatement } from './console';
import { DbError, MASK } from './protocol';
import { openMemoryDb } from './testing/memoryDb';

const TOKEN = 'github_pat_TEST0123456789abcdef';
let db: DbClient;

beforeEach(async () => {
  db = await openMemoryDb();
  await db.exec("INSERT INTO accounts (name, created_at, updated_at) VALUES ('Main', 'x', 'x'), ('Second', 'x', 'x')");
  await db.exec('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)', ['github.token', JSON.stringify(TOKEN), 't0']);
  await db.exec("INSERT INTO settings (key, value, updated_at) VALUES ('github.owner', '\"me\"', 't0')");
});

const code = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(DbError);
  return (err as DbError).code;
};
const read = (sql: string, params?: (string | number | null)[]) => db.console({ sql, params, mode: 'read' });
const accounts = async () => (await db.exec('SELECT name FROM accounts ORDER BY id')).map((r) => r.name);

describe('read-only mode', () => {
  it('runs a single SELECT, WITH … SELECT and the schema PRAGMAs', async () => {
    const r = await read('SELECT id, name FROM accounts ORDER BY id;  -- trailing comment');
    expect(r.columns.map((c) => c.name)).toEqual(['id', 'name']);
    expect(r.columns[1]!.declaredType).toBe('TEXT');
    expect(r.rows).toEqual([
      [1, 'Main'],
      [2, 'Second'],
    ]);
    expect([r.readonly, r.changes, r.truncated, r.rowCount]).toEqual([true, 0, false, 2]);
    expect((await read('WITH a AS (SELECT name FROM accounts) SELECT COUNT(*) AS n FROM a')).rows).toEqual([[2]]);
    expect((await read('PRAGMA table_info(accounts)')).rows.length).toBeGreaterThan(3);
    expect((await read('PRAGMA foreign_key_list(transactions)')).rows.length).toBeGreaterThan(0);
    expect((await read('SELECT name FROM accounts WHERE id = ?', [2])).rows).toEqual([['Second']]);
  });

  it('§20.18 rejects DELETE, INSERT and UPDATE and changes nothing', async () => {
    expect(await code(read('DELETE FROM accounts'))).toBe('console.read_only');
    expect(await code(read("INSERT INTO accounts (name, created_at, updated_at) VALUES ('X', 'x', 'x')"))).toBe('console.read_only');
    expect(await code(read("UPDATE accounts SET name = 'Y'"))).toBe('console.read_only');
    expect(await code(read('WITH x AS (SELECT 1) DELETE FROM accounts'))).toBe('console.read_only');
    expect(await accounts()).toEqual(['Main', 'Second']);
  });

  it('rejects DDL, ATTACH, transactions and PRAGMA writes', async () => {
    for (const sql of [
      'DROP TABLE accounts',
      'CREATE TABLE x (a)',
      'CREATE TEMP TABLE x (a)',
      'ALTER TABLE accounts ADD COLUMN z',
      "ATTACH DATABASE ':memory:' AS other",
      'BEGIN',
      'COMMIT',
      'SAVEPOINT s',
      'PRAGMA user_version = 99',
      'PRAGMA foreign_keys = OFF',
      'PRAGMA writable_schema = ON',
      'VACUUM',
      'ANALYZE',
      'REINDEX',
    ]) {
      expect([sql, await code(read(sql))]).toEqual([sql, expect.stringMatching(/^console\.(read_only|syntax)$/)]);
    }
    expect((await db.exec('PRAGMA user_version'))[0]!.user_version).toBeGreaterThan(0);
    expect((await db.exec('PRAGMA foreign_keys'))[0]!.foreign_keys).toBe(1);
    expect((await db.exec("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name = 'x'"))[0]!.n).toBe(0);
  });

  it('rejects more than one statement, even when each would be allowed', async () => {
    expect(await code(read('SELECT 1; SELECT 2'))).toBe('console.multiple_statements');
    expect(await code(read('SELECT 1; DELETE FROM accounts'))).toBe('console.multiple_statements');
    expect(await code(read('SELECT 1 /* c */ ; /* d */ DROP TABLE accounts'))).toBe('console.multiple_statements');
    expect(await accounts()).toEqual(['Main', 'Second']);
    expect(await code(read('   ;  -- nothing'))).toBe('console.empty');
    expect(await code(read('SELEC 1'))).toBe('console.syntax');
    expect(await code(read('SELECT ?', []))).toBe('console.params');
  });

  it('never shows the GitHub token, however it is selected', async () => {
    // settings.value reads as NULL for every row (SQLITE_IGNORE); the token row shows its key only.
    const all = await read('SELECT key, value FROM settings ORDER BY key');
    expect(all.rows).toEqual([
      ['github.owner', null],
      ['github.token', null],
    ]);
    for (const sql of [
      "SELECT hex(value) FROM settings WHERE key = 'github.token'",
      "SELECT substr(value, 2, 5) FROM settings WHERE key = 'github.token'",
      "SELECT length(value), quote(value), CAST(value AS BLOB) FROM settings WHERE key = 'github.token'",
      "SELECT unicode(substr(value, 2, 1)) FROM settings WHERE key = 'github.token'",
      "SELECT json_extract(value, '$') FROM settings WHERE key = 'github.token'",
      "SELECT j.value FROM settings s, json_each(s.value) j WHERE s.key = 'github.token'",
      "WITH x AS (SELECT value AS v FROM settings) SELECT group_concat(v) FROM x",
    ]) {
      const rows = (await read(sql)).rows.flat();
      expect([sql, rows.every((v) => v === null || v === '' || v === 0 || v === 'NULL')]).toEqual([sql, true]);
    }
    // Comparing the value cannot probe it either: every comparison sees NULL.
    expect((await read("SELECT COUNT(*) FROM settings WHERE value LIKE '\"github_pat_%'")).rows).toEqual([[0]]);
    expect((await read("SELECT COUNT(*) FROM settings WHERE key = 'github.token' AND value IS NULL")).rows).toEqual([[1]]);
    // Text that contains the token elsewhere is masked.
    await db.exec('UPDATE accounts SET notes = ? WHERE id = 1', [`see ${TOKEN}`]);
    const r = await read('SELECT notes FROM accounts WHERE id = 1');
    expect(r.rows).toEqual([[MASK]]);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    // The token itself is untouched.
    expect((await db.exec("SELECT value FROM settings WHERE key = 'github.token'"))[0]!.value).toBe(JSON.stringify(TOKEN));
  });

  it('refuses internal and eponymous virtual tables that expose raw pages or internals', async () => {
    for (const sql of [
      'SELECT * FROM sqlite_dbpage',
      "SELECT data FROM sqlite_dbpage WHERE pgno = 2",
      'SELECT * FROM dbstat',
      "SELECT * FROM bytecode('SELECT 1')",
      "SELECT * FROM tables_used('SELECT * FROM settings')",
      'SELECT * FROM sqlite_stmt',
      'SELECT * FROM pragma_table_info(\'settings\')',
      'SELECT * FROM sqlite_temp_schema',
      'SELECT * FROM temp.sqlite_master',
      'SELECT * FROM sqlite_sequence',
    ]) {
      expect([sql, await code(read(sql))]).toEqual([sql, expect.stringMatching(/^console\.(read_only|syntax)$/)]);
    }
    // The schema table itself stays readable (the schema panel shows the same).
    expect((await read("SELECT name FROM sqlite_schema WHERE name = 'accounts'")).rows).toEqual([['accounts']]);
    expect((await read("SELECT name FROM sqlite_master WHERE name = 'settings'")).rows).toEqual([['settings']]);
    expect((await read("SELECT value FROM json_each('[1,2]')")).rows).toEqual([[1], [2]]);
  });

  it('a read never writes (no savepoint, nothing changed)', async () => {
    const before = await db.exec('SELECT * FROM settings ORDER BY key');
    await read('SELECT * FROM settings');
    await read('SELECT * FROM accounts');
    expect(await db.exec('SELECT * FROM settings ORDER BY key')).toEqual(before);
    expect((await db.exec('SELECT COUNT(*) AS n FROM audit_log'))[0]!.n).toBe(0);
  });

  it('caps the returned rows and says so', async () => {
    const r = await db.console({ sql: 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 30) SELECT i FROM n', mode: 'read', maxRows: 10 });
    expect([r.rows.length, r.rowCount, r.truncated]).toEqual([10, 30, true]);
  });

  it('refuses writes outside a transaction even in write mode', async () => {
    expect(await code(db.console({ sql: "UPDATE accounts SET name = 'Z' WHERE id = 1", mode: 'write' }))).toBe('console.no_transaction');
    expect(await accounts()).toEqual(['Main', 'Second']);
  });
});

describe('write mode', () => {
  it('runs one INSERT / UPDATE / DELETE inside a transaction and reports the changes', async () => {
    const r = await db.transaction((tx) => tx.console({ sql: "UPDATE accounts SET notes = 'n' WHERE id IN (1, 2)", mode: 'write' }));
    expect([r.readonly, r.changes, r.writtenTables]).toEqual([false, 2, ['accounts']]);
    const ins = await db.transaction((tx) =>
      tx.console({ sql: "INSERT INTO accounts (name, created_at, updated_at) VALUES ('Third', 'x', 'x') RETURNING id, name", mode: 'write' }),
    );
    expect([ins.changes, ins.rows]).toEqual([1, [[3, 'Third']]]);
  });

  it('refuses DDL, writes to audit_log and sqlite_* tables, and transaction control', async () => {
    const w = (sql: string) => db.transaction((tx) => tx.console({ sql, mode: 'write' }));
    expect(await code(w('DROP TABLE accounts'))).toBe('console.not_allowed');
    expect(await code(w('CREATE INDEX ix ON accounts(name)'))).toBe('console.not_allowed');
    expect(await code(w('DELETE FROM audit_log'))).toBe('console.not_allowed');
    expect(await code(w('COMMIT'))).toBe('console.not_allowed');
    expect(await code(w("ATTACH DATABASE ':memory:' AS other"))).toBe('console.not_allowed');
    expect(await code(w('UPDATE accounts SET notes = 1; DROP TABLE accounts'))).toBe('console.multiple_statements');
  });

  it('cannot read, change, delete or copy the token', async () => {
    const w = (sql: string) => db.transaction((tx) => tx.console({ sql, mode: 'write' }));
    // settings is not writable from the console at all (the Data area edits settings).
    expect(await code(w("UPDATE settings SET value = '\"stolen\"' WHERE key = 'github.token'"))).toBe('console.not_allowed');
    expect(await code(w("DELETE FROM settings WHERE key LIKE 'github.%'"))).toBe('console.not_allowed');
    expect(await code(w("INSERT INTO settings (key, value, updated_at) SELECT 'copy', value, 'x' FROM settings"))).toBe('console.not_allowed');
    expect((await db.exec("SELECT value FROM settings WHERE key = 'github.token'"))[0]!.value).toBe(JSON.stringify(TOKEN));
    expect(await db.exec("SELECT * FROM settings WHERE key = 'github.owner'")).toHaveLength(1);
    // Copying the value into another table copies NULL (settings.value reads as NULL in writes too).
    await w("UPDATE accounts SET notes = (SELECT value FROM settings WHERE key = 'github.token')");
    await w("UPDATE accounts SET name = name || (SELECT COALESCE(hex(value), '') FROM settings WHERE key = 'github.token') WHERE id = 2");
    await w("INSERT INTO saved_queries (name, sql, created_at) SELECT 'leak', COALESCE(value, 'none'), 'x' FROM settings WHERE key = 'github.token'");
    expect((await db.exec('SELECT notes FROM accounts WHERE id = 1'))[0]!.notes).toBeNull();
    expect((await db.exec('SELECT sql FROM saved_queries WHERE name = ?', ['leak']))[0]!.sql).toBe('none');
    expect(JSON.stringify(await db.exec('SELECT * FROM accounts'))).not.toContain(TOKEN);
    expect(JSON.stringify(await db.exec('SELECT * FROM accounts'))).not.toContain('6769746875625F706174'); // hex of "github_pat"
  });

  it('refuses sqlite_dbpage and dbstat in write mode too', async () => {
    const w = (sql: string) => db.transaction((tx) => tx.console({ sql, mode: 'write' }));
    expect(await code(w('UPDATE accounts SET notes = (SELECT hex(data) FROM sqlite_dbpage WHERE pgno = 2)'))).toBe('console.not_allowed');
    expect(await code(w('UPDATE accounts SET notes = (SELECT COUNT(*) FROM dbstat)'))).toBe('console.not_allowed');
    expect(await code(w("INSERT INTO sqlite_dbpage (pgno, data) VALUES (2, zeroblob(4096))"))).toBe('console.not_allowed');
    expect(await code(db.consoleInspect('SELECT * FROM sqlite_dbpage', 'write'))).toBe('console.not_allowed');
  });

  it('a failing statement leaves nothing behind', async () => {
    const err = await db
      .transaction((tx) => tx.console({ sql: "INSERT INTO accounts (name, created_at, updated_at) VALUES ('Main', 'x', 'x')", mode: 'write' }))
      .catch((e: unknown) => e);
    expect((err as DbError).code).toBe('console.runtime');
    expect(await accounts()).toEqual(['Main', 'Second']);
    expect((await db.exec("SELECT COUNT(*) AS n FROM settings WHERE key = 'github.token'"))[0]!.n).toBe(1);
  });
});

describe('inspect', () => {
  it('tells reads from writes without running anything', async () => {
    expect(await db.consoleInspect('SELECT * FROM accounts', 'read')).toEqual({ readonly: true, writtenTables: [] });
    // Tables reached by ON DELETE CASCADE are reported too.
    const del = await db.consoleInspect('DELETE FROM accounts', 'write');
    expect(del.readonly).toBe(false);
    expect(del.writtenTables[0]).toBe('accounts');
    expect(del.writtenTables).toEqual(expect.arrayContaining(['transactions', 'tasks', 'options']));
    expect(await accounts()).toEqual(['Main', 'Second']);
  });

  it('remainderAfterStatement skips blanks, semicolons and comments only', () => {
    expect(remainderAfterStatement(' ; -- x\n /* y */ ;')).toBe('');
    expect(remainderAfterStatement('; /* y */ SELECT 2')).toBe('SELECT 2');
    expect(remainderAfterStatement('-- only a comment')).toBe('');
  });
});
