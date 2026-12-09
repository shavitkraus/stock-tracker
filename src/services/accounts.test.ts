import { describe, expect, it } from 'vitest';
import { openMemoryDb } from '../db/testing/memoryDb';
import { createAccount, deleteAccount, updateAccount } from './accounts';
import { loadAppData } from './appData';
import { ValidationError, type ServiceEnv } from './core';
import { insertTableRow, listTables, updateTableRow } from './dataArea';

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

describe('default fees per account (owner, 2026-12-07)', () => {
  const OWNER = {
    STOCK_USD: { minimum: 2, perUnit: 0.01 },
    STOCK_ILS: { minimum: 4.5, perUnit: 0.05 },
    OPTION_USD: { minimum: 2, perUnit: null },
    OPTION_ILS: { perUnit: null, minimum: null },
  };

  it('are saved with the account, audited, and loaded with the app data', async () => {
    const e = await env();
    const id = await createAccount(e, { name: 'Main', fees: OWNER });
    const fees = (await loadAppData(e)).accountFees.get(id);
    expect(fees).toEqual({
      STOCK_USD: { minimum: 2, perUnit: 0.01 },
      STOCK_ILS: { minimum: 4.5, perUnit: 0.05 },
      OPTION_USD: { minimum: 2, perUnit: null },
    });
    const audit = await e.db.exec("SELECT action FROM audit_log WHERE table_name = 'account_fees'");
    expect(audit.map((a) => a.action)).toEqual(['INSERT', 'INSERT', 'INSERT']);
  });

  it('rounds on write (money 2 dp, per unit 6 dp), updates and removes emptied sets', async () => {
    const e = await env();
    const id = await createAccount(e, { name: 'Main', fees: OWNER });
    await updateAccount(e, id, {
      name: 'Main',
      fees: { STOCK_USD: { minimum: 2.345, perUnit: 0.0123456789 }, OPTION_USD: { perUnit: null, minimum: null } },
    });
    const fees = (await loadAppData(e)).accountFees.get(id);
    expect(fees?.STOCK_USD).toEqual({ minimum: 2.35, perUnit: 0.012346 });
    expect(fees?.OPTION_USD).toBeUndefined();
    // Not sent = not touched.
    expect(fees?.STOCK_ILS).toEqual({ minimum: 4.5, perUnit: 0.05 });
    const actions = (await e.db.exec("SELECT action FROM audit_log WHERE table_name = 'account_fees' ORDER BY id")).map((a) => a.action);
    expect(actions.slice(3)).toEqual(['UPDATE', 'DELETE']);
  });

  it('refuse negative amounts with field paths', async () => {
    const e = await env();
    expect(await codes(createAccount(e, { name: 'A', fees: { STOCK_ILS: { minimum: -1, perUnit: null } } }))).toEqual([
      'fees.STOCK_ILS.minimum:not_negative',
    ]);
    expect((await e.db.exec('SELECT COUNT(*) AS n FROM accounts'))[0]!.n).toBe(0);
    await expect(e.db.exec("INSERT INTO account_fees (account_id, instrument, currency, per_unit, created_at, updated_at) VALUES (1, 'STOCK', 'USD', -1, 'x', 'x')")).rejects.toThrow();
  });

  it('a Data-area edit of the account keeps its fees; deleting the account deletes them', async () => {
    const e = await env();
    const id = await createAccount(e, { name: 'Main', fees: OWNER });
    await updateTableRow(e, 'accounts', id, { notes: 'x' });
    expect(Object.keys((await loadAppData(e)).accountFees.get(id) ?? {})).toHaveLength(3);
    await deleteAccount(e, id);
    expect((await e.db.exec('SELECT COUNT(*) AS n FROM account_fees'))[0]!.n).toBe(0);
  });

  it('are editable in the Data area with the same rules', async () => {
    const e = await env();
    const id = await createAccount(e, { name: 'Main' });
    const key = await insertTableRow(e, 'account_fees', { account_id: id, instrument: 'STOCK', currency: 'ILS', minimum: '4.555', per_unit: '0.05' });
    expect((await loadAppData(e)).accountFees.get(id)?.STOCK_ILS).toEqual({ minimum: 4.56, perUnit: 0.05 });
    expect(await codes(updateTableRow(e, 'account_fees', key, { per_unit: '-0.01' }))).toEqual(['per_unit:not_negative']);
    expect(await codes(insertTableRow(e, 'account_fees', { account_id: id, instrument: 'STOCK', currency: 'ILS' }))).toEqual(['account_id:duplicate']);
    expect(await codes(insertTableRow(e, 'account_fees', { account_id: id, instrument: 'BOND', currency: 'ILS' }))).toEqual(['instrument:invalid']);
    const info = (await listTables(e)).find((t) => t.name === 'account_fees');
    expect(info).toMatchObject({ readOnly: false, keyColumn: 'id' });
  });
});
