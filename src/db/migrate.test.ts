import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { describe, expect, it } from 'vitest';
import { execOn, execScript } from './executor';
import { LATEST_SCHEMA_VERSION, migrate, needsUpgrade } from './migrate';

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
