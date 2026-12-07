import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import { DbError } from '../../../../db/protocol';
import { dbErrorKey, describeDbError, stampedFileName } from './files';
import { countRows, formatBytes, mustReloadAfter, restoreOutcome, restoreSourceLabel, snapshotsNewestFirst, totalRows, trackRestoreCommit } from './restoreFlow';
import enBackup from '../../../i18n/locales/en/backup.json';
import heBackup from '../../../i18n/locales/he/backup.json';
import enSql from '../../../i18n/locales/en/sqlConsole.json';
import heSql from '../../../i18n/locales/he/sqlConsole.json';

/** Flattened keys of a locale file: 'a.b.c'. */
function keys(obj: unknown, prefix = ''): string[] {
  return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
}

describe('locale plurals (backup, sqlConsole)', () => {
  it('every plural text has _one/_other in English and _one/_two/_many/_other in Hebrew', () => {
    for (const [en, he] of [
      [enBackup, heBackup],
      [enSql, heSql],
    ] as const) {
      const enKeys = new Set(keys(en));
      const heKeys = new Set(keys(he));
      const plurals = new Set([...enKeys, ...heKeys].filter((k) => /_(one|two|many|other)$/.test(k)).map((k) => k.replace(/_(one|two|many|other)$/, '')));
      for (const base of plurals) {
        for (const s of ['one', 'other']) expect(enKeys.has(`${base}_${s}`), `en ${base}_${s}`).toBe(true);
        for (const s of ['one', 'two', 'many', 'other']) expect(heKeys.has(`${base}_${s}`), `he ${base}_${s}`).toBe(true);
      }
      // Same non-plural keys in both languages.
      const plain = (set: Set<string>) => [...set].filter((k) => !/_(one|two|many|other)$/.test(k)).sort();
      expect(plain(heKeys)).toEqual(plain(enKeys));
    }
  });

  it('has text for the restore.broken error', () => {
    expect(enBackup.error.restore.broken).toMatch(/reload/i);
    expect(heBackup.error.restore.broken.length).toBeGreaterThan(0);
  });
});

describe('restore preview helpers', () => {
  it('orders counts: main tables first, then by name, with the current counts', () => {
    const rows = countRows({ audit_log: 40, transactions: 12, accounts: 2, cash_cache: 3, securities: 5 }, { accounts: 1, transactions: 20 });
    expect(rows.map((r) => r.table)).toEqual(['accounts', 'securities', 'transactions', 'audit_log', 'cash_cache']);
    expect(rows[0]).toEqual({ table: 'accounts', count: 2, current: 1 });
    expect(rows[1]).toEqual({ table: 'securities', count: 5 });
    expect(totalRows({ a: 2, b: 3 })).toBe(5);
  });

  it('labels the source for the audit row', () => {
    expect(restoreSourceLabel({ kind: 'file', name: 'b.sqlite' })).toBe('file:b.sqlite');
    expect(
      restoreSourceLabel({ kind: 'snapshot', snapshot: { name: 's1', createdAt: '2026-12-06T08:00:00.000Z', reason: 'pre-restore', sizeBytes: 1 } }),
    ).toBe('snapshot:s1 (pre-restore, 2026-12-06T08:00:00.000Z)');
  });

  it('lists snapshots newest first and sizes them', () => {
    const s = (name: string, createdAt: string) => ({ name, createdAt, reason: 'manual', sizeBytes: 0 });
    expect(snapshotsNewestFirst([s('a', '2026-12-01T00:00:00Z'), s('b', '2026-12-03T00:00:00Z'), s('c', '2026-12-02T00:00:00Z')]).map((x) => x.name)).toEqual([
      'b',
      'c',
      'a',
    ]);
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(1_500_000)).toBe('1.5 MB');
  });
});

describe('restore commit outcome', () => {
  const result = { fromVersion: 2, counts: { accounts: 3 } };

  it('a replacement that resolved is a restore, even when a later step failed', () => {
    expect(restoreOutcome({ committed: result, failed: false })).toEqual({ kind: 'restored', result });
    const audit = new Error('audit failed');
    const o = restoreOutcome({ committed: result, failed: true, error: audit });
    expect(o).toEqual({ kind: 'restoredWithWarning', result, error: audit });
    expect(mustReloadAfter(o)).toBe(true);
  });

  it('a failure before the replacement is a failed restore, with no reload', () => {
    const err = new DbError('restore.broken', 'reopen failed');
    const o = restoreOutcome({ committed: null, failed: true, error: err });
    expect(o).toEqual({ kind: 'failed', error: err });
    expect(mustReloadAfter(o)).toBe(false);
  });

  it('trackRestoreCommit records only a resolved restoreCommit and passes the rest through', async () => {
    const calls: string[] = [];
    const db = {
      tag: 'db',
      async restoreCommit(token: string) {
        calls.push(`commit:${token}:${this.tag}`);
        if (token === 'bad') throw new Error('nope');
        return result;
      },
      async exec(sql: string) {
        calls.push(`exec:${sql}:${this.tag}`);
        return [];
      },
    };
    const ok = trackRestoreCommit(db);
    expect(ok.committed()).toBeNull();
    await ok.db.exec('SELECT 1');
    expect(ok.committed()).toBeNull();
    expect(await ok.db.restoreCommit('t1')).toBe(result);
    expect(ok.committed()).toBe(result);
    expect(ok.db.tag).toBe('db');

    const bad = trackRestoreCommit(db);
    await expect(bad.db.restoreCommit('bad')).rejects.toThrow('nope');
    expect(bad.committed()).toBeNull();
    expect(calls).toEqual(['exec:SELECT 1:db', 'commit:t1:db', 'commit:bad:db']);
  });
});

describe('file helpers', () => {
  it('names files with the Israel time', () => {
    // 08:05 UTC = 10:05 in Israel (winter)
    expect(stampedFileName('sql-result', 'csv', new Date('2026-12-06T08:05:00Z'))).toBe('sql-result_2026-12-06_1005.csv');
  });

  it('maps DbError codes to their namespace', () => {
    expect(dbErrorKey('console.read_only')).toBe('sqlConsole:error.console.read_only');
    expect(dbErrorKey('restore.newer_version')).toBe('backup:error.restore.newer_version');
  });

  it('describes a DbError by code plus the engine message, falling back to a generic text', () => {
    const texts: Record<string, string> = { 'sqlConsole:error.console.read_only': 'Read only!', 'backup:error.generic': 'Failed.' };
    const t = ((key: string) => texts[key] ?? '') as unknown as TFunction;
    expect(describeDbError(new DbError('console.read_only', 'attempt to write'), t)).toEqual({
      message: 'Read only!',
      detail: 'attempt to write',
      code: 'console.read_only',
    });
    expect(describeDbError(new DbError('snapshot.whatever', 'boom'), t)).toEqual({ message: 'Failed.', detail: 'boom', code: 'snapshot.whatever' });
  });
});
