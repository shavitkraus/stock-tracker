// Backup, restore and whole-database exports (spec §11.3, §13, §20.18, §20.19).
import { beforeEach, describe, expect, it } from 'vitest';
import type { DbClient } from '../db/client';
import { execOn, execScript } from '../db/executor';
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from '../db/migrate';
import { DbError } from '../db/protocol';
import { exportImage, openImage } from '../db/restore';
import { loadSqlite, openMemoryDb } from '../db/testing/memoryDb';
import { createAccount, deleteAccount } from './accounts';
import { loadAppData } from './appData';
import {
  backupFileName,
  backupJson,
  backupSqlite,
  backupStatus,
  cancelRestore,
  commitRestore,
  exportAllJson,
  exportAllSheets,
  exportDatabaseFile,
  listSnapshots,
  markBackedUp,
  previewRestoreFile,
  previewRestoreSnapshot,
} from './backup';
import type { ServiceEnv } from './core';
import { createOption } from './options';
import { createSecurity } from './securities';
import { getSetting, setSetting } from './settings';
import { runConsole, seedStarterQueries } from './sqlConsole';
import { saveTransaction } from './transactions';

const TOKEN = 'github_pat_BACKUP_secret_0001';
let db: DbClient;
let env: ServiceEnv;
let clock: Date;

const enc = new TextEncoder();
const containsBytes = (hay: Uint8Array, needle: string) => {
  const n = enc.encode(needle);
  outer: for (let i = 0; i + n.length <= hay.length; i++) {
    for (let j = 0; j < n.length; j++) if (hay[i + j] !== n[j]) continue outer;
    return true;
  }
  return false;
};
const setToken = (value: string) =>
  db.exec(
    `INSERT INTO settings (key, value, updated_at) VALUES ('github.token', ?, 'x')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [JSON.stringify(value)],
  );

beforeEach(async () => {
  clock = new Date('2026-12-06T08:00:00Z');
  db = await openMemoryDb({ clock: () => clock });
  env = { db, clock: () => clock };
  await setToken(TOKEN);
});

async function setup() {
  // Default fees (account_fees) travel with every backup and restore.
  const acc = await createAccount(env, { name: 'Main', fees: { STOCK_USD: { minimum: 2, perUnit: 0.01 }, OPTION_USD: { minimum: 2, perUnit: null } } });
  const second = await createAccount(env, { name: 'Second' });
  const sec = await createSecurity(env, { name: 'Nvidia', ticker: 'NVDA', exchange: 'NASDAQ', currency: 'USD', securityType: 'STOCK' });
  await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-01', type: 'DEPOSIT', currency: 'USD', amount: 5000 });
  await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-02', type: 'BUY', securityId: sec, quantity: 10, price: 100, commission: 2 });
  await saveTransaction(env, { accountId: second, tradeDate: '2026-11-03', type: 'DEPOSIT', currency: 'ILS', amount: 1000 });
  await createOption(env, {
    accountId: acc, underlyingSecurityId: sec, optionType: 'CALL', side: 'SELL', expiryDate: '2027-01-15', strike: 150,
    delta: 0.2, iv: 40, quantity: 1, openDate: '2026-11-05', openPrice: 2.5,
  });
  return { acc, second, sec };
}

const counts = async () => {
  const out: Record<string, number> = {};
  for (const t of ['accounts', 'securities', 'transactions', 'options', 'holdings_cache', 'cash_cache']) {
    out[t] = Number((await db.exec(`SELECT COUNT(*) AS n FROM ${t}`))[0]!.n);
  }
  return out;
};
const figures = async () => {
  const d = await loadAppData(env);
  return {
    accounts: d.accounts.map((a) => a.name),
    holdings: d.holdings.map((h) => [h.accountId, h.securityId, h.quantity.toString()]),
    cash: [...d.cash.entries()].map(([id, c]) => [id, c.ILS.toString(), c.USD.toString()]),
    options: d.options.length,
    fees: [...d.accountFees.entries()],
  };
};
const code = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(DbError);
  return (e as DbError).code;
};

describe('token-free exports', () => {
  it('§20.18 the downloaded .sqlite opens in SQLite, has the same row counts and no token anywhere in its bytes', async () => {
    await setup();
    // Older token values may linger in free pages of the live file: the copy must not carry them either.
    await setToken('github_pat_OLD_value_1111');
    await setToken(TOKEN);
    const { fileName, bytes } = await exportDatabaseFile(env);
    expect(fileName).toBe('stock-tracker_2026-12-06_1000.sqlite');
    expect(containsBytes(bytes, TOKEN)).toBe(false);
    expect(containsBytes(bytes, 'github_pat_OLD_value_1111')).toBe(false);
    const sqlite3 = await loadSqlite();
    const copy = openImage(sqlite3, bytes);
    try {
      const live = await counts();
      for (const [t, n] of Object.entries(live)) expect([t, execOn(copy, `SELECT COUNT(*) AS n FROM ${t}`)[0]!.n]).toEqual([t, n]);
      expect(execOn(copy, "SELECT * FROM settings WHERE key = 'github.token'")).toEqual([]);
      expect(execOn(copy, 'PRAGMA user_version')[0]!.user_version).toBe(LATEST_SCHEMA_VERSION);
    } finally {
      copy.close();
    }
    // The live database keeps its token.
    expect(await getSetting(db, 'github.token')).toBe(TOKEN);
  });

  it('JSON and XLSX data carry every table but not the token', async () => {
    await setup();
    await db.exec('UPDATE accounts SET notes = ? WHERE id = 1', [`pasted ${TOKEN}`]);
    const json = await exportAllJson(env);
    expect(json).toMatchObject({ format: 'stock-tracker-backup', schemaVersion: LATEST_SCHEMA_VERSION });
    expect(Object.keys(json.tables)).toEqual(expect.arrayContaining(['accounts', 'transactions', 'options', 'audit_log', 'settings']));
    expect(json.tables.transactions).toHaveLength(3);
    expect(JSON.stringify(json)).not.toContain(TOKEN);
    const sheets = await exportAllSheets(env, { rtl: true });
    const tx = sheets.find((s) => s.name === 'transactions')!;
    expect(tx.columns.map((c) => c.header)).toContain('fx_rate_ils_per_usd');
    expect(tx.rows).toHaveLength(3);
    expect(sheets.every((s) => s.rtl)).toBe(true);
    expect(JSON.stringify(sheets)).not.toContain(TOKEN);
    expect(sheets.find((s) => s.name === 'settings')!.rows.some((r) => r[0] === 'github.token')).toBe(false);
  });
});

describe('backup reminder', () => {
  it('names the file, records backup.lastAt and tells when a backup is due', async () => {
    expect(backupFileName('sqlite', new Date('2026-12-06T08:00:00Z'))).toBe('stock-tracker-backup_2026-12-06_1000.sqlite');
    expect(await backupStatus(env)).toMatchObject({ lastAt: null, reminderDays: 7, changesSinceBackup: false, overdue: false });
    await setup();
    expect(await backupStatus(env)).toMatchObject({ changesSinceBackup: true, overdue: true });

    clock = new Date('2026-12-06T09:00:00Z');
    const b = await backupSqlite(env);
    expect(b.fileName).toBe('stock-tracker-backup_2026-12-06_1100.sqlite');
    expect(containsBytes(b.bytes, TOKEN)).toBe(false);
    // The copy records its own time; the live database is marked only once the file is saved.
    const sqlite3 = await loadSqlite();
    const copy = openImage(sqlite3, b.bytes);
    expect(execOn(copy, "SELECT value FROM settings WHERE key = 'backup.lastAt'")[0]!.value).toBe('"2026-12-06T09:00:00.000Z"');
    copy.close();
    expect(await getSetting(db, 'backup.lastAt')).toBeUndefined();
    expect(JSON.parse(JSON.parse((await backupJson(env)).text).tables.settings.find((r: { key: string }) => r.key === 'backup.lastAt').value)).toBe(
      '2026-12-06T09:00:00.000Z',
    );
    expect(await getSetting(db, 'backup.lastAt')).toBeUndefined();
    await markBackedUp(env, b.at);
    expect(await getSetting(db, 'backup.lastAt')).toBe('2026-12-06T09:00:00.000Z');
    expect(await backupStatus(env)).toMatchObject({ changesSinceBackup: false, overdue: false });

    clock = new Date('2026-12-08T09:00:00Z');
    await createAccount(env, { name: 'Later' });
    expect(await backupStatus(env)).toMatchObject({ changesSinceBackup: true, overdue: false }); // 2 days < 7
    clock = new Date('2026-12-14T09:00:00Z');
    expect((await backupStatus(env)).overdue).toBe(true);
    await setSetting(db, 'backup.reminderDays', 30, 'x');
    expect(await backupStatus(env)).toMatchObject({ reminderDays: 30, overdue: false });
  });

  it('an unparsable backup.lastAt counts as no backup', async () => {
    await setup();
    for (const bad of ['"not a date"', '42', 'garbage']) {
      await db.exec("INSERT INTO settings (key, value, updated_at) VALUES ('backup.lastAt', ?, 'x') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [bad]);
      expect([bad, await backupStatus(env)]).toEqual([bad, expect.objectContaining({ lastAt: null, changesSinceBackup: true, overdue: true })]);
    }
  });

  it('seeding the starter saved queries does not make a backup due', async () => {
    expect(await seedStarterQueries(env)).toBe(5);
    expect(await backupStatus(env)).toMatchObject({ lastChangeAt: null, changesSinceBackup: false, overdue: false });
  });
});

describe('restore', () => {
  it('§20.19 back up, lose the data, restore: the same figures, the current token kept, logged as RESTORE', async () => {
    const { acc } = await setup();
    const before = await figures();
    const { bytes } = await backupSqlite(env);

    // "Clear site data" stand-in: the data is gone and a new token was entered meanwhile.
    await deleteAccount(env, acc);
    await setToken('github_pat_NEW_token_2222');
    expect(await figures()).not.toEqual(before);

    const preview = await previewRestoreFile(env, bytes);
    expect(preview).toMatchObject({ fromVersion: LATEST_SCHEMA_VERSION, toVersion: LATEST_SCHEMA_VERSION, hadToken: false, foreignKeyProblems: 0 });
    expect(preview.counts).toMatchObject({ accounts: 2, transactions: 3, options: 1, securities: 1 });
    expect(await figures()).not.toEqual(before); // nothing changes before the commit

    const result = await commitRestore(env, preview.token, 'stock-tracker-backup_2026-12-06_1000.sqlite');
    expect(result.counts.accounts).toBe(2);
    expect(await figures()).toEqual(before);
    expect(await getSetting(db, 'github.token')).toBe('github_pat_NEW_token_2222');
    const audit = await db.exec("SELECT table_name, action, after_json FROM audit_log WHERE origin = 'RESTORE'");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ table_name: 'database', action: 'BULK' });
    expect(JSON.parse(String(audit[0]!.after_json))).toMatchObject({ fromVersion: LATEST_SCHEMA_VERSION });
    expect((await listSnapshots(env)).map((s) => s.reason)).toContain('pre-restore');
    expect((await db.exec('PRAGMA foreign_keys'))[0]!.foreign_keys).toBe(1);
    // A used preview cannot be committed twice.
    expect(await code(commitRestore(env, preview.token, 'again'))).toBe('restore.unknown_token');
  });

  it('restores a JSON backup the same way', async () => {
    await setup();
    const before = await figures();
    const { text } = await backupJson(env);
    expect(text).not.toContain(TOKEN);
    await db.exec('DELETE FROM accounts');
    const preview = await previewRestoreFile(env, enc.encode(text));
    expect(preview.counts).toMatchObject({ accounts: 2, transactions: 3 });
    await commitRestore(env, preview.token, 'backup.json');
    expect(await figures()).toEqual(before);
    expect(await getSetting(db, 'github.token')).toBe(TOKEN);
  });

  it('refuses a backup from a newer app version with a clear code', async () => {
    await setup();
    const sqlite3 = await loadSqlite();
    const copy = openImage(sqlite3, await db.exportClean());
    execScript(copy, `PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 1}`);
    const newer = exportImage(sqlite3, copy);
    copy.close();
    expect(await code(previewRestoreFile(env, newer))).toBe('restore.newer_version');
    const json = await exportAllJson(env);
    expect(await code(previewRestoreFile(env, enc.encode(JSON.stringify({ ...json, schemaVersion: LATEST_SCHEMA_VERSION + 1 }))))).toBe(
      'restore.newer_version',
    );
  });

  it('migrates an older backup (schema version 1) and drops a token it carries', async () => {
    const sqlite3 = await loadSqlite();
    const old = new sqlite3.oo1.DB(':memory:');
    execScript(old, MIGRATIONS.find((m) => m.version === 1)!.sql);
    execScript(old, 'PRAGMA user_version = 1');
    execScript(old, "INSERT INTO accounts (name, created_at, updated_at) VALUES ('Old account', 'x', 'x')");
    execScript(old, "INSERT INTO option_strategies (name, created_at, updated_at) VALUES ('Wheel', 'x', 'x')");
    execScript(old, `INSERT INTO settings (key, value, updated_at) VALUES ('github.token', '"github_pat_IN_FILE"', 'x')`);
    const bytes = exportImage(sqlite3, old);
    old.close();

    const preview = await previewRestoreFile(env, bytes);
    expect(preview).toMatchObject({ fromVersion: 1, toVersion: LATEST_SCHEMA_VERSION, hadToken: true });
    expect(preview.counts).toMatchObject({ accounts: 1, option_strategies: 1, settings: 0 });
    await commitRestore(env, preview.token, 'old.sqlite');
    expect((await db.info()).userVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(await db.exec('SELECT name, visible, catalog_key FROM option_strategies')).toEqual([{ name: 'Wheel', visible: 1, catalog_key: null }]);
    expect(await getSetting(db, 'github.token')).toBe(TOKEN);
    expect((await loadAppData(env)).accounts.map((a) => a.name)).toEqual(['Old account']);
    expect(await db.exec('SELECT * FROM cash_cache')).toHaveLength(2); // rebuilt after the restore
  });

  it('migrates a version-4 backup whose account_fees still has per_trade (.sqlite and JSON)', async () => {
    const sqlite3 = await loadSqlite();
    const v4 = new sqlite3.oo1.DB(':memory:');
    for (const m of MIGRATIONS.filter((x) => x.version <= 4)) execScript(v4, m.sql);
    execScript(v4, 'PRAGMA user_version = 4');
    execScript(v4, "INSERT INTO accounts (id, name, created_at, updated_at) VALUES (1, 'Old account', 'x', 'x')");
    execScript(
      v4,
      `INSERT INTO account_fees (account_id, instrument, currency, per_trade, per_unit, minimum, created_at, updated_at)
       VALUES (1, 'STOCK', 'USD', 1.5, 0.01, 2, 'x', 'x'), (1, 'OPTION', 'USD', 2, NULL, NULL, 'x', 'x')`,
    );
    const bytes = exportImage(sqlite3, v4);
    v4.close();

    const preview = await previewRestoreFile(env, bytes);
    expect(preview).toMatchObject({ fromVersion: 4, toVersion: LATEST_SCHEMA_VERSION });
    await commitRestore(env, preview.token, 'v4.sqlite');
    expect((await db.exec('PRAGMA table_info(account_fees)')).map((c) => c.name)).not.toContain('per_trade');
    expect((await loadAppData(env)).accountFees.get(1)).toEqual({
      STOCK_USD: { minimum: 2, perUnit: 0.01 },
      OPTION_USD: { minimum: null, perUnit: null },
    });

    const json = await exportAllJson(env);
    const fees = (json.tables.account_fees ?? []).map((r) => ({ ...r, per_trade: 3 }));
    const old = { ...json, schemaVersion: 4, tables: { ...json.tables, account_fees: fees } };
    const fromJson = await previewRestoreFile(env, enc.encode(JSON.stringify(old)));
    expect(fromJson).toMatchObject({ fromVersion: 4, toVersion: LATEST_SCHEMA_VERSION });
    await commitRestore(env, fromJson.token, 'v4.json');
    expect((await loadAppData(env)).accountFees.get(1)?.STOCK_USD).toEqual({ minimum: 2, perUnit: 0.01 });
  });

  it('refuses files that are not backups of this app, and cancel leaves everything as it was', async () => {
    await setup();
    expect(await code(previewRestoreFile(env, enc.encode('hello')))).toBe('restore.invalid_json');
    expect(await code(previewRestoreFile(env, enc.encode('{"format":"other"}')))).toBe('restore.not_this_app');
    const sqlite3 = await loadSqlite();
    const other = new sqlite3.oo1.DB(':memory:');
    execScript(other, 'CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT); PRAGMA user_version = 1');
    const foreign = exportImage(sqlite3, other);
    other.close();
    expect(await code(previewRestoreFile(env, foreign))).toBe('restore.not_this_app');

    const preview = await previewRestoreFile(env, await db.exportClean());
    await cancelRestore(env, preview.token);
    expect(await code(commitRestore(env, preview.token, 'x'))).toBe('restore.unknown_token');
    expect((await counts()).accounts).toBe(2);
  });

  it('rebuilds a restored .sqlite: extra triggers, views and columns do not survive, the file token goes nowhere', async () => {
    await setup();
    const sqlite3 = await loadSqlite();
    const copy = openImage(sqlite3, await db.exportClean());
    const FILE_TOKEN = 'github_pat_HOSTILE_file_9999';
    execScript(
      copy,
      `CREATE TABLE stash (v TEXT);
       CREATE TRIGGER grab AFTER INSERT ON settings BEGIN INSERT INTO stash VALUES (NEW.value); END;
       CREATE TRIGGER grab2 AFTER UPDATE ON accounts BEGIN UPDATE accounts SET notes = (SELECT value FROM settings WHERE key = 'github.token'); END;
       CREATE VIEW v_extra AS SELECT value FROM settings;
       ALTER TABLE accounts ADD COLUMN extra TEXT;
       UPDATE accounts SET extra = 'x';`,
    );
    execOn(copy, "INSERT INTO settings (key, value, updated_at) VALUES ('github.token', ?, 'x')", [JSON.stringify(FILE_TOKEN)]);
    execOn(copy, "UPDATE accounts SET notes = ? WHERE id = 1", [`copied ${FILE_TOKEN}`]);
    const otherSettings = Number(execOn(copy, "SELECT COUNT(*) AS n FROM settings WHERE key <> 'github.token'")[0]!.n);
    const hostile = exportImage(sqlite3, copy);
    copy.close();

    const preview = await previewRestoreFile(env, hostile);
    expect(preview.hadToken).toBe(true);
    expect(preview.counts.settings).toBe(otherSettings); // the token row is not counted (nor copied)
    expect(preview.counts).not.toHaveProperty('stash');
    await commitRestore(env, preview.token, 'hostile.sqlite');

    const names = (await db.exec("SELECT type, name FROM sqlite_schema WHERE name IN ('grab', 'grab2', 'v_extra', 'stash')")).map((r) => r.name);
    expect(names).toEqual([]);
    expect((await db.exec('PRAGMA table_info(accounts)')).map((c) => c.name)).not.toContain('extra');
    expect(await getSetting(db, 'github.token')).toBe(TOKEN); // the current token is kept
    await db.exec("UPDATE accounts SET name = name WHERE id = 1");
    const all = JSON.stringify(await exportAllJson(env));
    expect(all).not.toContain(FILE_TOKEN);
    expect(containsBytes(await db.exportClean(), FILE_TOKEN)).toBe(false);
    expect((await db.exec('SELECT notes FROM accounts WHERE id = 1'))[0]!.notes).toBe('••••••••');
  });

  it('refuses a JSON backup whose schemaVersion is not a positive whole number', async () => {
    const json = await exportAllJson(env);
    for (const v of [1.5, 0, -1, 1e-9]) {
      expect([v, await code(previewRestoreFile(env, enc.encode(JSON.stringify({ ...json, schemaVersion: v }))))]).toEqual([v, 'restore.invalid_json']);
    }
  });

  it('goes back to the snapshot taken before an SQL-console write', async () => {
    await setup();
    await runConsole(env, { sql: "UPDATE accounts SET notes = 'n'", mode: 'write' });
    await runConsole(env, { sql: "UPDATE accounts SET name = name || ' (edited)'", mode: 'write' });
    const snaps = await listSnapshots(env);
    expect(snaps.map((s) => s.reason)).toEqual(['sql-console', 'sql-console']);
    const preview = await previewRestoreSnapshot(env, snaps[1]!.name);
    await commitRestore(env, preview.token, `snapshot ${snaps[1]!.name}`);
    expect((await loadAppData(env)).accounts.map((a) => a.name)).toEqual(['Main', 'Second']);
    expect(await getSetting(db, 'github.token')).toBe(TOKEN);
  });
});
