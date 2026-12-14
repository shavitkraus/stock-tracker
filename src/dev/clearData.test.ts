import { describe, expect, it } from 'vitest';
import { openMemoryDb } from '../db/testing/memoryDb';
import type { ServiceEnv } from '../services/core';
import { clearData } from './clearData';
import { seedTestData } from './testData';

describe('clearData (dev only)', () => {
  it('keeps securities, accounts and settings, and deletes the rest only after confirmation', async () => {
    const env: ServiceEnv = { db: await openMemoryDb(), clock: () => new Date('2026-12-06T08:00:00Z') };
    const all = (sql: string) => env.db.exec(sql);
    const count = async (table: string) => Number((await all(`SELECT count(*) AS n FROM ${table}`))[0]?.n);
    await seedTestData(env);
    const kept = ['securities', 'accounts', 'account_fees', 'settings', 'option_strategies'];
    const before = await Promise.all(kept.map((t) => all(`SELECT * FROM ${t}`)));
    const transactions = await count('transactions');

    expect(await clearData(env, () => false)).toBeNull();
    expect(await count('transactions')).toBe(transactions);

    const cleared = await clearData(env, () => true);
    expect(cleared).toMatchObject({ transactions, options: 10 });
    for (const t of ['transactions', 'options', 'tasks', 'watchlist', 'import_batches', 'holdings_cache']) {
      expect(await count(t), t).toBe(0);
    }
    expect(await Promise.all(kept.map((t) => all(`SELECT * FROM ${t}`)))).toEqual(before);
    expect(await all('SELECT * FROM cash_cache WHERE balance <> 0')).toEqual([]);

    // Nothing left to delete: no second question.
    expect(await clearData(env, () => { throw new Error('asked'); })).toBeNull();
  });
});
