// Token scrubbing (spec §6.4): no copy of the database, and no free page of the live file, may
// keep the GitHub token's bytes after it was set, changed or cleared.
import { describe, expect, it } from 'vitest';
import { DbError } from './protocol';
import { cleanCopy, exportImage, openImage } from './restore';
import { containsText } from './secrets';
import { loadSqlite, openMemoryDb, rawImageOf } from './testing/memoryDb';

const T1 = 'github_pat_FIRST_aaaaaaaaaaaaaaaa';
const T2 = 'github_pat_SECOND_bbbbbbbbbbbbbbb';

const setToken = (db: Awaited<ReturnType<typeof openMemoryDb>>, token: string) =>
  db.exec(
    `INSERT INTO settings (key, value, updated_at) VALUES ('github.token', ?, 'x')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [JSON.stringify(token)],
  );

describe('token scrubbing', () => {
  it('the export has no token bytes after the token was set, changed and cleared', async () => {
    const db = await openMemoryDb();
    await db.exec("INSERT INTO accounts (name, created_at, updated_at) VALUES ('Main', 'x', 'x')");
    await setToken(db, T1);
    expect(containsText(await db.exportClean(), T1)).toBe(false);
    await setToken(db, T2);
    const afterChange = await db.exportClean();
    expect([containsText(afterChange, T1), containsText(afterChange, T2)]).toEqual([false, false]);
    await db.exec("DELETE FROM settings WHERE key = 'github.token'");
    const afterClear = await db.exportClean();
    expect([containsText(afterClear, T1), containsText(afterClear, T2)]).toEqual([false, false]);
    // secure_delete: the live file keeps no old value in a freed cell either.
    expect([containsText(rawImageOf(db), T1), containsText(rawImageOf(db), T2)]).toEqual([false, false]);
    await db.vacuum();
    expect(containsText(rawImageOf(db), T2)).toBe(false);
  });

  it('the export carries extra settings into the copy only', async () => {
    const db = await openMemoryDb();
    const copy = openImage(await loadSqlite(), await db.exportClean({ 'backup.lastAt': JSON.stringify('2026-12-07T08:00:00.000Z'), 'github.token': '"x"' }));
    try {
      expect(copy.selectValue("SELECT value FROM settings WHERE key = 'backup.lastAt'")).toBe('"2026-12-07T08:00:00.000Z"');
      expect(copy.selectValue("SELECT COUNT(*) FROM settings WHERE key = 'github.token'")).toBe(0);
    } finally {
      copy.close();
    }
    expect(await db.exec("SELECT * FROM settings WHERE key = 'backup.lastAt'")).toEqual([]);
  });

  it('cleanCopy refuses when the token bytes are still in the image', async () => {
    const sqlite3 = await loadSqlite();
    const src = new sqlite3.oo1.DB(':memory:');
    try {
      src.exec("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT); CREATE TABLE other (t TEXT)");
      src.exec({ sql: "INSERT INTO settings VALUES ('github.token', ?, 'x')", bind: [JSON.stringify(T1)] });
      // A copy of the token somewhere the strip does not reach (here: another table's text).
      src.exec({ sql: 'INSERT INTO other VALUES (?)', bind: [`x${T1}x`] });
      const err = (() => {
        try {
          cleanCopy(sqlite3, exportImage(sqlite3, src));
          return null;
        } catch (e) {
          return e;
        }
      })();
      expect(err).toBeInstanceOf(DbError);
      expect((err as DbError).code).toBe('export.token_found');
    } finally {
      src.close();
    }
  });
});
