// Data area (spec §11.1, §20.7, §20.18) against in-memory SQLite.
import { beforeEach, describe, expect, it } from 'vitest';
import type { DbClient } from '../db/client';
import { MASK } from '../db/protocol';
import { openMemoryDb } from '../db/testing/memoryDb';
import { createAccount } from './accounts';
import { loadAppData } from './appData';
import { ValidationError, type ServiceEnv } from './core';
import {
  deleteImpact,
  deleteTableRow,
  duplicateDraft,
  duplicateTableRow,
  foreignKeyChoices,
  getTableRow,
  insertTableRow,
  listTables,
  readAllRows,
  readTable,
  resolveForeignKey,
  updateTableRow,
} from './dataArea';
import { createSecurity } from './securities';
import { HoldingIntegrityError, saveTransaction } from './transactions';

const TOKEN = 'github_pat_DATAAREA_secret_42';
let db: DbClient;
let env: ServiceEnv;

beforeEach(async () => {
  db = await openMemoryDb();
  env = { db, clock: () => new Date('2026-12-06T08:00:00Z') };
  await db.exec('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)', ['github.token', JSON.stringify(TOKEN), 'x']);
});

async function setup() {
  const acc = await createAccount(env, { name: 'Main' });
  const other = await createAccount(env, { name: 'Other' });
  const sec = await createSecurity(env, { name: 'Nvidia', ticker: 'NVDA', exchange: 'NASDAQ', currency: 'USD', securityType: 'STOCK' });
  await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-01', type: 'DEPOSIT', currency: 'USD', amount: 5000 });
  await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-02', type: 'BUY', securityId: sec, quantity: 10, price: 100 });
  return { acc, other, sec };
}

const issueCodes = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ValidationError);
  return (err as ValidationError).issues.map((i) => `${i.path}:${i.code}`);
};
const dataAudit = () => db.exec("SELECT table_name, row_id, action, before_json, after_json FROM audit_log WHERE origin = 'DATA_AREA' ORDER BY id");

describe('catalogue', () => {
  it('lists every table and view with kind, read-only flag, counts, real columns and foreign keys', async () => {
    await setup();
    const tables = await listTables(env);
    const byName = new Map(tables.map((t) => [t.name, t]));
    for (const n of [
      'accounts', 'securities', 'transactions', 'watchlist', 'tasks', 'fx_rates', 'settings', 'import_batches', 'saved_queries',
      'audit_log', 'holdings_cache', 'cash_cache', 'options', 'option_strategies',
      'v_transactions', 'v_holdings', 'v_cash', 'v_open_orders', 'v_open_tasks', 'v_options',
    ]) expect(byName.has(n)).toBe(true);
    expect(tables[0]!.name).toBe('accounts');
    expect(tables.at(-1)!.kind).toBe('view');
    expect(byName.get('accounts')).toMatchObject({ kind: 'table', readOnly: false, rowCount: 2, keyColumn: 'id', editVia: 'service' });
    expect(byName.get('settings')).toMatchObject({ keyColumn: 'key', editVia: 'constraints' });
    expect(byName.get('holdings_cache')).toMatchObject({ kind: 'cache', readOnly: true, rowCount: 1 });
    expect(byName.get('audit_log')).toMatchObject({ kind: 'audit', readOnly: true });
    expect(byName.get('v_holdings')).toMatchObject({ kind: 'view', readOnly: true, keyColumn: null });
    expect(byName.get('options')!.readOnly).toBe(false);
    const tx = byName.get('transactions')!;
    const acc = tx.columns.find((c) => c.name === 'account_id')!;
    expect(acc).toMatchObject({ type: 'INTEGER', notNull: true, pk: 0, references: { table: 'accounts', column: 'id' }, readOnly: false });
    expect(tx.columns.find((c) => c.name === 'id')).toMatchObject({ pk: 1, readOnly: true });
    expect(tx.foreignKeys).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ column: 'account_id', table: 'accounts', onDelete: 'CASCADE' }),
        expect.objectContaining({ column: 'security_id', table: 'securities', onDelete: 'RESTRICT' }),
        expect.objectContaining({ column: 'origin_order_id', table: 'transactions', onDelete: 'SET NULL' }),
      ]),
    );
    expect(byName.get('options')!.foreignKeys.map((f) => f.table).sort()).toEqual(['accounts', 'option_strategies', 'securities']);
  });
});

describe('reading', () => {
  it('pages, filters, searches and sorts on raw values', async () => {
    const { acc, sec } = await setup();
    for (let i = 3; i <= 9; i++) {
      await saveTransaction(env, { accountId: acc, tradeDate: `2026-11-0${i}`, type: 'DEPOSIT', currency: 'ILS', amount: i * 10 });
    }
    const page = await readTable(env, { table: 'transactions', pageSize: 3, page: 1, sort: [{ column: 'trade_date', dir: 'desc' }] });
    expect(page.total).toBe(9);
    expect(page.rows.map((r) => r.trade_date)).toEqual(['2026-11-06', '2026-11-05', '2026-11-04']);
    expect(Object.keys(page.rows[0]!)).toContain('fx_rate_ils_per_usd');

    const deposits = await readTable(env, {
      table: 'transactions',
      filters: [
        { column: 'type', op: 'equals', value: 'DEPOSIT' },
        { column: 'amount', op: 'range', min: '40', max: 70 },
        { column: 'security_id', op: 'isNull' },
      ],
      sort: [{ column: 'amount', dir: 'asc' }],
    });
    expect(deposits.rows.map((r) => r.amount)).toEqual([40, 50, 60, 70]);
    const byDate = await readTable(env, { table: 'transactions', filters: [{ column: 'created_at', op: 'range', min: '2026-12-06', max: '2026-12-06' }] });
    expect(byDate.total).toBe(9); // date part of a timestamp
    const contains = await readTable(env, { table: 'securities', filters: [{ column: 'name', op: 'contains', value: 'vid' }] });
    expect(contains.rows.map((r) => r.id)).toEqual([sec]);
    expect((await readTable(env, { table: 'v_transactions', search: 'nvda' })).total).toBe(1);
    expect((await readTable(env, { table: 'v_holdings' })).rows[0]).toMatchObject({ ticker: 'NVDA', quantity: 10, purchase_cost: 1000 });
    await expect(readTable(env, { table: 'transactions', sort: [{ column: 'nope', dir: 'asc' }] })).rejects.toBeInstanceOf(ValidationError);
    await expect(readTable(env, { table: 'nope' })).rejects.toBeInstanceOf(ValidationError);
  });

  it('never shows the token: masked in settings, not searchable, masked wherever it was copied', async () => {
    const { acc } = await setup();
    await db.exec('UPDATE accounts SET notes = ? WHERE id = ?', [`token ${TOKEN}`, acc]);
    const settings = await readTable(env, { table: 'settings' });
    expect(settings.rows.find((r) => r.key === 'github.token')!.value).toBe(MASK);
    expect((await readTable(env, { table: 'settings', search: 'DATAAREA' })).total).toBe(0);
    expect((await readTable(env, { table: 'settings', filters: [{ column: 'value', op: 'contains', value: 'github_pat' }] })).total).toBe(0);
    const accounts = await readAllRows(env, { table: 'accounts' });
    expect(accounts.rows.find((r) => r.id === acc)!.notes).toBe(MASK);
    expect((await getTableRow(env, 'settings', 'github.token'))!.value).toBe(MASK);
    const everything = JSON.stringify(
      await Promise.all((await listTables(env)).map((t) => readAllRows(env, { table: t.name }))),
    );
    expect(everything).not.toContain(TOKEN);
  });

  it('follows foreign keys and offers choices for them', async () => {
    const { acc, sec } = await setup();
    const target = await resolveForeignKey(env, 'transactions', 'security_id', sec);
    expect(target).toMatchObject({ table: 'securities', column: 'id', value: sec, row: { ticker: 'NVDA' } });
    expect(await resolveForeignKey(env, 'transactions', 'notes', 'x')).toBeNull();
    // the page names the rows its links point to, without the token
    const page = await readTable(env, { table: 'transactions' });
    expect(page.labels.security_id![String(sec)]).toBe('NVDA — Nvidia');
    expect(page.labels.account_id![String(acc)]).toBe('Main');
    expect(page.labels.notes).toBeUndefined();
    await db.exec('UPDATE accounts SET name = ? WHERE id = ?', [`Main ${TOKEN}`, acc]);
    expect(JSON.stringify((await readTable(env, { table: 'transactions' })).labels)).not.toContain(TOKEN);
    await db.exec("UPDATE accounts SET name = 'Main' WHERE id = ?", [acc]);
    expect(await foreignKeyChoices(env, 'transactions', 'account_id')).toEqual([
      { key: acc, label: 'Main' },
      { key: acc + 1, label: 'Other' },
    ]);
    expect(await foreignKeyChoices(env, 'watchlist', 'security_id', 'nvd')).toEqual([{ key: sec, label: 'NVDA — Nvidia (NASDAQ)' }]);
  });

  it('states what a delete would touch', async () => {
    const { acc, sec } = await setup();
    const account = await deleteImpact(env, 'accounts', acc);
    expect(account).toMatchObject({ blocked: false, firstLevelOnly: false });
    expect(account.effects).toContainEqual({ table: 'transactions', column: 'account_id', action: 'CASCADE', count: 2, depth: 1, via: null });
    // The derived caches are not the owner's data: not listed.
    expect(account.effects.some((e) => e.table === 'holdings_cache' || e.table === 'cash_cache')).toBe(false);
    const security = await deleteImpact(env, 'securities', sec);
    expect(security).toMatchObject({ blocked: true, firstLevelOnly: false });
    expect(security.effects).toContainEqual(expect.objectContaining({ table: 'transactions', column: 'security_id', action: 'RESTRICT', count: 1 }));
  });

  it('follows cascades to the second level', async () => {
    const { acc, other } = await setup();
    // A transaction of the other account that points at one of acc's transactions (origin_order_id, SET NULL).
    await db.exec(
      `INSERT INTO transactions (account_id, trade_date, type, currency, amount, origin_order_id, created_at, updated_at)
       SELECT ?, trade_date, type, currency, amount, id, created_at, updated_at FROM transactions WHERE account_id = ? AND type = 'DEPOSIT'`,
      [other, acc],
    );
    const impact = await deleteImpact(env, 'accounts', acc);
    expect(impact.effects).toContainEqual({ table: 'transactions', column: 'origin_order_id', action: 'SET NULL', count: 1, depth: 2, via: 'transactions' });
    expect(impact.firstLevelOnly).toBe(false);
  });
});

describe('edit mode', () => {
  it('§20.18 an edit appears in the business data and in audit_log with origin DATA_AREA', async () => {
    const { acc } = await setup();
    await updateTableRow(env, 'accounts', acc, { name: 'Renamed', notes: 'from the data area' });
    const data = await loadAppData(env);
    expect(data.accountMap.get(acc)).toMatchObject({ name: 'Renamed', notes: 'from the data area' });
    const audit = await dataAudit();
    expect(audit.at(-1)).toMatchObject({ table_name: 'accounts', row_id: acc, action: 'UPDATE' });
    expect(JSON.parse(String(audit.at(-1)!.before_json)).name).toBe('Main');
    expect(JSON.parse(String(audit.at(-1)!.after_json)).name).toBe('Renamed');
  });

  it('§20.7 rejects overselling without force and accepts it with force; caches follow', async () => {
    const { acc, sec } = await setup();
    const sale = { account_id: acc, trade_date: '2026-11-10', type: 'SELL', security_id: sec, quantity: '15', price: '120' };
    await expect(insertTableRow(env, 'transactions', sale)).rejects.toBeInstanceOf(HoldingIntegrityError);
    expect((await readTable(env, { table: 'transactions', filters: [{ column: 'type', op: 'equals', value: 'SELL' }] })).total).toBe(0);
    const id = await insertTableRow(env, 'transactions', sale, { force: true });
    const row = await getTableRow(env, 'transactions', id);
    expect(row).toMatchObject({ type: 'SELL', quantity: 15, currency: 'USD', amount: 1800 });
    expect((await db.exec('SELECT * FROM holdings_cache'))).toHaveLength(0); // quantity −5 is not a holding
    expect((await db.exec('SELECT balance FROM cash_cache WHERE account_id = ? AND currency = ?', [acc, 'USD']))[0]!.balance).toBe(5800);
    expect((await dataAudit()).map((a) => [a.table_name, a.action])).toContainEqual(['transactions', 'INSERT']);
  });

  it('validates through the business schema and reports real column names', async () => {
    const { acc, sec } = await setup();
    expect(await issueCodes(insertTableRow(env, 'transactions', { account_id: acc, trade_date: '2026-02-30', type: 'BUY', security_id: sec, quantity: 1, price: 1 }))).toEqual([
      'trade_date:invalid',
    ]);
    expect(await issueCodes(insertTableRow(env, 'accounts', { name: 'Main' }))).toEqual(['name:duplicate']);
    expect(await issueCodes(insertTableRow(env, 'accounts', { name: 'X', is_active: 5 }))).toEqual(['is_active:invalid']);
    expect(await issueCodes(insertTableRow(env, 'accounts', { name: 'X', nope: 1 }))).toEqual(['nope:unknown_column']);
    expect(await issueCodes(insertTableRow(env, 'watchlist', { security_id: 'abc', added_date: '2026-12-01' }))).toEqual(['security_id:number']);
    expect(await issueCodes(updateTableRow(env, 'accounts', acc, { id: 99 }))).toEqual(['id:read_only_column']);
    expect(await issueCodes(updateTableRow(env, 'securities', sec, { price_status: 'FAILED' }))).toEqual(['price_status:read_only_column']);
    expect(await issueCodes(insertTableRow(env, 'fx_rates', { rate_date: '2026-12-01', rate: -1, source: 'MANUAL', fetched_at: 'x' }))).toEqual(['rate:positive']);
    expect(await issueCodes(insertTableRow(env, 'tasks', { security_id: 999, due_date: '2026-12-01', description: 'x' }))).toEqual([
      ':foreign_key',
    ]);
  });

  it('a price edit is a manual price (source MANUAL, last update now)', async () => {
    const { sec } = await setup();
    await updateTableRow(env, 'securities', sec, { current_price: '123.5' });
    expect(await getTableRow(env, 'securities', sec)).toMatchObject({
      current_price: 123.5,
      price_source: 'MANUAL',
      price_status: 'OK',
      price_updated_at: '2026-12-06T08:00:00.000Z',
    });
  });

  it('views, caches and audit_log refuse writes', async () => {
    const { acc } = await setup();
    for (const t of ['v_holdings', 'holdings_cache', 'cash_cache', 'audit_log']) {
      expect(await issueCodes(insertTableRow(env, t, { account_id: acc }))).toEqual([':read_only_table']);
      expect(await issueCodes(updateTableRow(env, t, 1, { account_id: acc }))).toEqual([':read_only_table']);
      expect(await issueCodes(deleteTableRow(env, t, 1))).toEqual([':read_only_table']);
    }
  });

  it('the GitHub token cannot be written through the Data area', async () => {
    expect(await issueCodes(updateTableRow(env, 'settings', 'github.token', { value: '"other"' }))).toEqual(['key:secret_setting']);
    expect(await issueCodes(deleteTableRow(env, 'settings', 'github.token'))).toEqual(['key:secret_setting']);
    expect(await issueCodes(insertTableRow(env, 'settings', { key: 'github.token', value: '"x"' }))).toContain('key:secret_setting');
    expect((await db.exec("SELECT value FROM settings WHERE key = 'github.token'"))[0]!.value).toBe(JSON.stringify(TOKEN));
    // Other settings: JSON values, audited without an integer id.
    expect(await issueCodes(insertTableRow(env, 'settings', { key: 'ui.pageSize', value: 'twenty' }))).toEqual(['value:invalid_json']);
    expect(await insertTableRow(env, 'settings', { key: 'ui.pageSize', value: '20' })).toBe('ui.pageSize');
    await updateTableRow(env, 'settings', 'ui.pageSize', { value: '25' });
    expect(await getTableRow(env, 'settings', 'ui.pageSize')).toMatchObject({ value: '25', updated_at: '2026-12-06T08:00:00.000Z' });
    const audit = await dataAudit();
    expect(audit.map((a) => [a.table_name, a.row_id, a.action])).toEqual([
      ['settings', null, 'INSERT'],
      ['settings', null, 'UPDATE'],
    ]);
    expect(JSON.stringify(await db.exec('SELECT * FROM audit_log'))).not.toContain(TOKEN);
  });

  it('deletes with cascades, audited', async () => {
    const { acc, sec } = await setup();
    await expect(deleteTableRow(env, 'securities', sec)).rejects.toThrow(/in use/);
    const impact = await deleteTableRow(env, 'accounts', acc);
    expect(impact.effects).toContainEqual(expect.objectContaining({ table: 'transactions', column: 'account_id', action: 'CASCADE', count: 2 }));
    expect(await db.exec('SELECT * FROM transactions WHERE account_id = ?', [acc])).toHaveLength(0);
    expect((await dataAudit()).at(-1)).toMatchObject({ table_name: 'accounts', row_id: acc, action: 'DELETE' });
  });

  it('duplicates a row (and generic tables work through SQLite constraints)', async () => {
    const { sec } = await setup();
    const w = await insertTableRow(env, 'watchlist', { security_id: sec, added_date: '2026-12-01', alert_price: '150', notes: 'n' });
    expect(await duplicateDraft(env, 'watchlist', w)).toEqual({
      security_id: sec,
      added_date: '2026-12-01',
      alert_price: 150,
      alert_direction: 'ABOVE',
      notes: 'n',
    });
    const copy = await duplicateTableRow(env, 'watchlist', w, { notes: 'copy' });
    expect(await getTableRow(env, 'watchlist', copy)).toMatchObject({ security_id: sec, notes: 'copy', alert_direction: 'ABOVE' });
    const fx = await insertTableRow(env, 'fx_rates', { rate_date: '2026-12-01', rate: '3.3', source: 'MANUAL', fetched_at: '2026-12-01T10:00:00Z' });
    expect(await issueCodes(duplicateTableRow(env, 'fx_rates', fx))).toEqual(['rate_date:duplicate']); // UNIQUE (rate_date, source)
    const q = await insertTableRow(env, 'saved_queries', { name: 'Mine', sql: 'SELECT 1' });
    expect(await getTableRow(env, 'saved_queries', q)).toMatchObject({ name: 'Mine', created_at: '2026-12-06T08:00:00.000Z' });
    const task = await insertTableRow(env, 'tasks', { security_id: sec, due_date: '2026-12-10', description: 'Check', status: 'DONE', done_note: 'ok' });
    expect(await getTableRow(env, 'tasks', task)).toMatchObject({ status: 'DONE', done_note: 'ok' });
    const strategy = await insertTableRow(env, 'option_strategies', { name: 'My wheel', visible: 0 });
    expect(await getTableRow(env, 'option_strategies', strategy)).toMatchObject({ name: 'My wheel', visible: 0, catalog_key: null });
    const legs = '[{"side":"BUY","type":"CALL","quantity":2,"note":null}]';
    const full = await insertTableRow(env, 'option_strategies', { name: 'Full', direction: 'BULLISH', summary: 'why', legs });
    expect(await getTableRow(env, 'option_strategies', full)).toMatchObject({ direction: 'BULLISH', summary: 'why', legs });
    expect(await getTableRow(env, 'option_strategies', await duplicateTableRow(env, 'option_strategies', full, { name: 'Full 2' }))).toMatchObject({ legs });
    expect(await issueCodes(insertTableRow(env, 'option_strategies', { name: 'Bad', legs: '{oops' }))).toEqual(['legs:legs_json']);
  });

  it('never duplicates the token setting, and masks the token in other drafts', async () => {
    expect(await issueCodes(duplicateDraft(env, 'settings', 'github.token'))).toEqual(['key:secret_setting']);
    expect(await issueCodes(duplicateTableRow(env, 'settings', 'github.token', { key: 'copy' }))).toEqual(['key:secret_setting']);
    expect(await db.exec("SELECT * FROM settings WHERE key = 'copy'")).toEqual([]);
    const { acc } = await setup();
    await db.exec('UPDATE accounts SET notes = ? WHERE id = ?', [`pasted ${TOKEN}`, acc]);
    const draft = await duplicateDraft(env, 'accounts', acc);
    expect(draft.notes).toBe(MASK);
    expect(JSON.stringify(draft)).not.toContain(TOKEN);
  });

  it('numbers are decimal only ("0x10", "Infinity", "1_000" are refused)', async () => {
    const { sec } = await setup();
    for (const bad of ['0x10', '0b1', '0o7', 'Infinity', '1_000', '1e', '.', '12abc', ' ']) {
      const codes = await issueCodes(insertTableRow(env, 'watchlist', { security_id: sec, added_date: '2026-12-01', alert_price: bad }));
      expect([bad, codes]).toEqual([bad, bad.trim() === '' ? expect.any(Array) : ['alert_price:number']]);
    }
    const w = await insertTableRow(env, 'watchlist', { security_id: sec, added_date: '2026-12-01', alert_price: ' +1.5e2 ' });
    expect((await getTableRow(env, 'watchlist', w))!.alert_price).toBe(150);
  });

  it('the audit log masks any value that contains the token', async () => {
    const { acc } = await setup();
    await updateTableRow(env, 'accounts', acc, { notes: `see ${TOKEN} here` });
    const audit = JSON.stringify(await db.exec('SELECT * FROM audit_log'));
    expect(audit).not.toContain(TOKEN);
    expect(audit).toContain(MASK);
  });
});
