import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { describe, expect, it } from 'vitest';
import { execOn, execScript } from './executor';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, migrate, needsUpgrade } from './migrate';

describe('migrate', () => {
  it('upgrades a database created by the M0 spike and keeps its settings', async () => {
    const sqlite3 = await sqlite3InitModule();
    const db = new sqlite3.oo1.DB(':memory:');
    // Exactly what the M0 diagnostics page created (user_version stayed 0).
    db.exec("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)");
    db.exec("INSERT INTO settings VALUES ('github.owner', 'someone', 'x'), ('diag.bootCount', '7', 'x')");
    const target = {
      userVersion: () => Number(execOn(db, 'PRAGMA user_version')[0]?.user_version ?? 0),
      script: (sql: string) => execScript(db, sql),
    };
    expect(needsUpgrade(target.userVersion())).toBe(false); // version 0: nothing to snapshot
    expect(migrate(target)).toBe(LATEST_SCHEMA_VERSION);
    expect(execOn(db, "SELECT value FROM settings WHERE key = 'github.owner'")[0]?.value).toBe('someone');
    expect(execOn(db, "SELECT COUNT(*) AS n FROM sqlite_schema WHERE name = 'transactions'")[0]?.n).toBe(1);
    // Running again is a no-op.
    expect(migrate(target)).toBe(LATEST_SCHEMA_VERSION);
  });

  it('002 adds the catalogue key (unique when set) and visibility to strategies of a version-1 database', async () => {
    const sqlite3 = await sqlite3InitModule();
    const db = new sqlite3.oo1.DB(':memory:');
    const target = {
      userVersion: () => Number(execOn(db, 'PRAGMA user_version')[0]?.user_version ?? 0),
      script: (sql: string) => execScript(db, sql),
    };
    // A database at version 1 with one strategy of the owner's.
    const v1 = MIGRATIONS.find((m) => m.version === 1)!;
    execScript(db, v1.sql);
    execScript(db, 'PRAGMA user_version = 1');
    db.exec("INSERT INTO option_strategies (name, notes, created_at, updated_at) VALUES ('Wheel', 'mine', 'x', 'x')");
    expect(needsUpgrade(1)).toBe(LATEST_SCHEMA_VERSION > 1);

    migrate(target);
    expect(target.userVersion()).toBe(LATEST_SCHEMA_VERSION);
    // The existing row is kept, visible and custom.
    expect(execOn(db, 'SELECT name, notes, catalog_key, visible FROM option_strategies')).toEqual([
      { name: 'Wheel', notes: 'mine', catalog_key: null, visible: 1 },
    ]);
    // Any number of custom rows (null key); a catalogue key at most once; visible is 0 or 1.
    db.exec("INSERT INTO option_strategies (name, created_at, updated_at) VALUES ('Other', 'x', 'x')");
    db.exec("INSERT INTO option_strategies (name, catalog_key, created_at, updated_at) VALUES ('Long Call', 'long-call', 'x', 'x')");
    expect(() =>
      db.exec("INSERT INTO option_strategies (name, catalog_key, created_at, updated_at) VALUES ('Long Call 2', 'long-call', 'x', 'x')"),
    ).toThrow(/UNIQUE/);
    expect(() => db.exec("UPDATE option_strategies SET visible = 2 WHERE name = 'Other'")).toThrow(/CHECK/);
    db.exec("UPDATE option_strategies SET visible = 0 WHERE name = 'Other'");
    expect(execOn(db, "SELECT visible FROM option_strategies WHERE name = 'Other'")[0]?.visible).toBe(0);
  });

  it('006 adds manual option prices and the Buy → Stop Loss link to a version-5 database', async () => {
    const sqlite3 = await sqlite3InitModule();
    const db = new sqlite3.oo1.DB(':memory:');
    const target = {
      userVersion: () => Number(execOn(db, 'PRAGMA user_version')[0]?.user_version ?? 0),
      script: (sql: string) => execScript(db, sql),
    };
    for (const m of MIGRATIONS.filter((x) => x.version <= 5)) execScript(db, m.sql);
    execScript(db, 'PRAGMA user_version = 5');
    db.exec("INSERT INTO accounts (id, name, created_at, updated_at) VALUES (1, 'A', 'x', 'x')");
    db.exec("INSERT INTO securities (id, name, ticker, exchange, currency, security_type, created_at, updated_at) VALUES (1, 'Q', 'QQQ', 'NASDAQ', 'USD', 'ETF', 'x', 'x')");
    db.exec(`INSERT INTO options (account_id, underlying_security_id, option_type, side, expiry_date, strike, delta, iv, quantity,
             open_date, open_price, created_at, updated_at) VALUES (1, 1, 'PUT', 'SELL', '2027-01-15', 600, -0.3, 20, -1, '2026-12-01', 5, 'x', 'x')`);
    db.exec("INSERT INTO transactions (account_id, trade_date, type, created_at, updated_at) VALUES (1, '2026-12-01', 'DEPOSIT', 'x', 'x')");

    migrate(target);
    expect(target.userVersion()).toBe(LATEST_SCHEMA_VERSION);
    expect(execOn(db, 'SELECT last_price, prev_price, last_price_at, market_value, unrealised_pl, daily_pl FROM v_options')).toEqual([
      { last_price: null, prev_price: null, last_price_at: null, market_value: null, unrealised_pl: null, daily_pl: null },
    ]);
    expect(execOn(db, 'SELECT source_buy_id FROM transactions')).toEqual([{ source_buy_id: null }]);
    db.exec('UPDATE options SET last_price = 3, prev_price = 4');
    expect(execOn(db, 'SELECT market_value, unrealised_pl, daily_pl FROM v_options')).toEqual([{ market_value: -300, unrealised_pl: 200, daily_pl: 100 }]);
    expect(() => db.exec('UPDATE options SET last_price = -1')).toThrow(/CHECK/);
  });

  it('007 adds direction, summary and legs to strategies and keeps the rows', async () => {
    const sqlite3 = await sqlite3InitModule();
    const db = new sqlite3.oo1.DB(':memory:');
    const target = {
      userVersion: () => Number(execOn(db, 'PRAGMA user_version')[0]?.user_version ?? 0),
      script: (sql: string) => execScript(db, sql),
    };
    for (const m of MIGRATIONS.filter((x) => x.version <= 6)) execScript(db, m.sql);
    execScript(db, 'PRAGMA user_version = 6');
    db.exec("INSERT INTO option_strategies (name, notes, created_at, updated_at) VALUES ('Wheel', 'mine', 'x', 'x')");

    migrate(target);
    expect(target.userVersion()).toBe(LATEST_SCHEMA_VERSION);
    expect(execOn(db, 'SELECT name, notes, direction, summary, legs FROM option_strategies')).toEqual([
      { name: 'Wheel', notes: 'mine', direction: null, summary: null, legs: null },
    ]);
    expect(() => db.exec("UPDATE option_strategies SET direction = 'UP'")).toThrow(/CHECK/);
    expect(() => db.exec("UPDATE option_strategies SET legs = 'oops'")).toThrow(/CHECK/);
  });

  it('refuses a database from a newer app version', async () => {
    const sqlite3 = await sqlite3InitModule();
    const db = new sqlite3.oo1.DB(':memory:');
    db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 1}`);
    expect(() =>
      migrate({
        userVersion: () => Number(execOn(db, 'PRAGMA user_version')[0]?.user_version ?? 0),
        script: (sql) => execScript(db, sql),
      }),
    ).toThrow('newer than this app');
  });
});
