import { describe, expect, it } from 'vitest';
import { openMemoryDb } from '../db/testing/memoryDb';
import { createAccount, updateAccount } from './accounts';
import { loadAppData } from './appData';
import { ValidationError, type ServiceEnv } from './core';
import { updateTableRow } from './dataArea';

async function env(): Promise<ServiceEnv> {
  return { db: await openMemoryDb(), clock: () => new Date('2026-12-07T10:00:00Z') };
}

const codes = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ValidationError) return e.issues.map((i) => `${i.path}:${i.code}`);
    throw e;
  }
  return [];
};

describe('account number and user number (owner, 2026-12-07)', () => {
  it('are optional, alphanumeric, trimmed, and show in the app data', async () => {
    const e = await env();
    const id = await createAccount(e, { name: 'Main', accountNumber: ' 12345AB ', userNumber: 'u77' });
    const none = await createAccount(e, { name: 'Other', accountNumber: '', userNumber: null });
    const data = await loadAppData(e);
    expect(data.accountMap.get(id)).toMatchObject({ accountNumber: '12345AB', userNumber: 'u77' });
    expect(data.accountMap.get(none)).toMatchObject({ accountNumber: null, userNumber: null });
  });

  it('refuse spaces, hyphens and non-Latin letters', async () => {
    const e = await env();
    expect(await codes(createAccount(e, { name: 'A', accountNumber: '123-456' }))).toEqual(['accountNumber:alphanumeric']);
    expect(await codes(createAccount(e, { name: 'B', userNumber: '12 34' }))).toEqual(['userNumber:alphanumeric']);
    expect(await codes(createAccount(e, { name: 'C', accountNumber: 'אב12' }))).toEqual(['accountNumber:alphanumeric']);
    const id = await createAccount(e, { name: 'D' });
    expect(await codes(updateAccount(e, id, { name: 'D', userNumber: 'x.y' }))).toEqual(['userNumber:alphanumeric']);
  });

  it('are guarded by a CHECK in the database too (SQL console, imports)', async () => {
    const e = await env();
    const id = await createAccount(e, { name: 'Main' });
    await expect(e.db.exec("UPDATE accounts SET account_number = '12-3' WHERE id = ?", [id])).rejects.toThrow();
    await expect(e.db.exec("UPDATE accounts SET user_number = '' WHERE id = ?", [id])).rejects.toThrow();
    await e.db.exec("UPDATE accounts SET account_number = 'AB12' WHERE id = ?", [id]);
  });

  it('can be edited in the Data area with the same rule', async () => {
    const e = await env();
    const id = await createAccount(e, { name: 'Main' });
    await updateTableRow(e, 'accounts', id, { account_number: 'ZX9' });
    expect((await loadAppData(e)).accountMap.get(id)?.accountNumber).toBe('ZX9');
    expect(await codes(updateTableRow(e, 'accounts', id, { user_number: 'a b' }))).toEqual(['user_number:alphanumeric']);
  });
});
