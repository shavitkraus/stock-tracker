import { describe, expect, it, vi } from 'vitest';
import { openMemoryDb } from '../db/testing/memoryDb';
import { createAccount } from '../services/accounts';
import { exportDatabaseFile } from '../services/backup';
import { loadCopy } from './loadCopy';

const names = async (db: Awaited<ReturnType<typeof openMemoryDb>>) => (await db.exec('SELECT name FROM accounts')).map((r) => r.name);

describe('loading the local copy', () => {
  it('fills an empty browser without asking, and asks before replacing data', async () => {
    const source = { db: await openMemoryDb() };
    await createAccount(source, { name: 'From copy', color: '#3b82f6' });
    const { bytes } = await exportDatabaseFile(source);

    const empty = { db: await openMemoryDb() };
    const ask = vi.fn(() => false);
    expect(await loadCopy(empty, bytes, ask)).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(await names(empty.db)).toEqual(['From copy']);

    const used = { db: await openMemoryDb() };
    await createAccount(used, { name: 'Mine', color: '#3b82f6' });
    expect(await loadCopy(used, bytes, ask)).toBe(false);
    expect(await names(used.db)).toEqual(['Mine']);
    expect(await loadCopy(used, bytes, () => true)).toBe(true);
    expect(await names(used.db)).toEqual(['From copy']);
  });
});
