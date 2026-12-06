import { describe, expect, it } from 'vitest';
import { openMemoryDb } from '../db/testing/memoryDb';
import type { ServiceEnv } from '../services/core';
import { seedTestData } from './testData';

const count = async (env: ServiceEnv, sql: string) => (await env.db.exec<{ n: number }>(sql))[0]?.n;

describe('seedTestData (dev only)', () => {
  it('fills an empty database, then refuses to run again', async () => {
    const env: ServiceEnv = { db: await openMemoryDb(), clock: () => new Date('2026-12-06T08:00:00Z') };
    expect(await seedTestData(env)).toBe(true);
    expect(await count(env, 'SELECT count(*) AS n FROM accounts')).toBe(2);
    expect(await count(env, 'SELECT count(*) AS n FROM securities')).toBe(4);
    expect(await count(env, "SELECT count(*) AS n FROM transactions WHERE type = 'DEPOSIT'")).toBe(4);
    expect(await count(env, "SELECT count(*) AS n FROM transactions WHERE type IN ('BUY', 'SELL')")).toBe(10);
    expect(await count(env, 'SELECT count(*) AS n FROM options')).toBe(10);
    expect(await count(env, 'SELECT count(*) AS n FROM options WHERE strategy_id IS NULL')).toBe(0);
    expect(await count(env, "SELECT count(*) AS n FROM options WHERE close_reason = 'EXPIRED'")).toBe(2);
    expect(await count(env, "SELECT count(*) AS n FROM options WHERE close_reason = 'CLOSED'")).toBe(2);
    expect(await count(env, 'SELECT count(*) AS n FROM cash_cache WHERE balance < 0')).toBe(0);
    expect(await seedTestData(env)).toBe(false);
    expect(await count(env, 'SELECT count(*) AS n FROM accounts')).toBe(2);
  });
});
