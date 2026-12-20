import { beforeEach, describe, expect, it } from 'vitest';
import { utils, write } from 'xlsx';
import type { DbClient } from '../../db/client';
import { loadTransactions } from '../../db/repositories/read';
import { openMemoryDb } from '../../db/testing/memoryDb';
import { createAccount } from '../accounts';
import { loadSecurityRows } from '../appData';
import type { ServiceEnv } from '../core';
import { createSecurity } from '../securities';
import { planBroker, type BrokerChoices } from './brokerCsv';
import { accountOfFile, readBrokerFile } from './brokerFile';
import { commitBrokerPlan } from './commit';
import { compareBroker } from './compareBroker';
import { undoImportBatch } from './undo';

// Invented trades in Meitav's layout, newest first. Opening cash 1,000 ₪.
const HEADER = ['תאריך', 'סוג פעולה', 'שם נייר', "מס' נייר / סימבול", 'כמות', 'שער ביצוע', 'מטבע', 'עמלת פעולה', 'עמלות נלוות', 'תמורה במט"ח', 'תמורה בשקלים', 'יתרה שקלית', 'אומדן מס רווחי הון', ''];
type Row = [string, string, string, string, number, number | string, '₪ ' | '$ ', number, number, number];
const ROWS: Row[] = [
  // date, type, name, number, quantity, price, currency, commission, foreign, shekels
  ['20/03/2025', 'מכירה רצף', 'קרן א', '7000001', 5, 11000, '₪ ', 3, 0, 547],
  ['20/03/2025', 'מכירה רצף', 'קרן א', '7000001', 5, 11000, '₪ ', 3, 0, 547],
  ['19/03/2025', 'מכירה שח', 'זיכוי מס', '9992983', 10, 100, '₪ ', 0, 0, 10],
  ['18/03/2025', 'עמלה מזומן בשח', 'עמלה', '900', 0, ' - ', '₪ ', 0, 0, -4],
  ['18/03/2025', 'קניה שח', 'מס ששולם', '9992983', 40, 100, '₪ ', 0, 0, -40],
  ['18/03/2025', 'ריבית מזומן בשח', 'ריבית', '9999905', 0, ' - ', '₪ ', 0, 0, -2],
  ['17/03/2025', 'משיכה', 'מס לשלם', '9992983', 40, 100, '₪ ', 0, 0, 0],
  ['12/03/2025', 'מכירה שח', 'קרן ב', '7000002', 1000, 150, '₪ ', 0, 0, 1500],
  ['10/03/2025', 'קניה חול מטח', 'AAA INC', 'AAA', 2, 100, '$ ', 7.5, -207.5, 0],
  ['09/03/2025', 'קניה שח', 'B USD/ILS 3.6', '99028', 300, 360, '₪ ', 0, 0, -1080],
  ['06/03/2025', 'הע/פנמ מזומן בשח', 'העברה פנימית', '900', 500, ' - ', '₪ ', 0, 0, -500],
  ['05/03/2025', 'קניה רצף', 'קרן א', '7000001', 10, 10000, '₪ ', 3, 0, -1003],
  ['02/03/2025', 'העברה מזומן בשח', 'העברה', '900', 4000, ' - ', '₪ ', 0, 0, 4000],
];
function fileBytes(rows: Row[] = ROWS): ArrayBuffer {
  let balance = 1000;
  const body = [...rows]
    .reverse()
    .map((r) => [...r.slice(0, 7), r[7], 0, r[8], r[9], (balance = Math.round((balance + r[9]) * 100) / 100), 0, ''])
    .reverse();
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet([HEADER, ...body, ['']]), 'Sheet 1');
  return write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
}

describe('Meitav transactions report', () => {
  let db: DbClient;
  let env: ServiceEnv;
  let account: { id: number; name: string };
  const ids: Record<string, number> = {};
  beforeEach(async () => {
    db = await openMemoryDb();
    env = { db, clock: () => new Date('2026-12-16T10:00:00Z') };
    account = { id: await createAccount(env, { name: 'Broker', color: '#3b82f6' }), name: 'Broker' };
    ids.AAA = await createSecurity(env, { name: 'AAA', ticker: 'AAA', exchange: 'NYSE', currency: 'USD', securityType: 'STOCK' });
    ids.FUND = await createSecurity(env, { name: 'Fund A', ticker: 'FND.A', exchange: 'TASE', currency: 'ILS', securityType: 'FUND' });
  });
  const context = async () => ({ account, securities: await loadSecurityRows(db), transactions: await loadTransactions(db) });
  const file = () => readBrokerFile(fileBytes(), 'data 1234567 2025.xlsx');
  const plan = async (choices: BrokerChoices = {}) => planBroker(await file(), await context(), choices);
  const linked = (): BrokerChoices => ({ links: { '7000001': ids.FUND!, '7000002': 'new' } });

  it('loads trades, cash movements, taxes, fees and interest; the rest is left out and the balance still adds up', async () => {
    const p = await plan(linked());
    expect(p.rows.filter((r) => r.status === 'ready').map((r) => r.txs[0])).toMatchObject([
      { tradeDate: '2025-03-02', type: 'DEPOSIT', currency: 'ILS', amount: 4000 },
      { tradeDate: '2025-03-05', type: 'BUY', quantity: 10, price: 100, commission: 3, currency: 'ILS' },
      { tradeDate: '2025-03-06', type: 'WITHDRAWAL', currency: 'ILS', amount: 500 },
      { tradeDate: '2025-03-09', type: 'FX_CONVERSION', fxFromCurrency: 'ILS', fxFromAmount: 1080, fxToAmount: 300, fxRateIlsPerUsd: 3.6 },
      { tradeDate: '2025-03-10', type: 'BUY', quantity: 2, price: 100, commission: 7.5, currency: 'USD' },
      { tradeDate: '2025-03-18', type: 'FEE', currency: 'ILS', amount: 2, notes: 'ריבית' },
      { tradeDate: '2025-03-18', type: 'TAX', currency: 'ILS', amount: 40 },
      { tradeDate: '2025-03-18', type: 'FEE', currency: 'ILS', amount: 4 },
      // A credit is a negative tax.
      { tradeDate: '2025-03-19', type: 'TAX', currency: 'ILS', amount: -10 },
      { tradeDate: '2025-03-20', type: 'SELL', quantity: 5, price: 110, commission: 3 },
      { tradeDate: '2025-03-20', type: 'SELL', quantity: 5, price: 110, commission: 3 },
    ]);
    expect(p.rows.filter((r) => r.status === 'excluded').map((r) => r.reason)).toEqual(['taxEntry']);
    expect(p.cashCheck).toEqual({ expected: 4975, computed: 4975, ok: true, currency: 'ILS' });
    expect(p.excludedCash).toEqual({ ILS: 0, USD: 0 });
    expect(p.openingCash).toEqual({ amount: 1000, currency: 'ILS', date: '2025-03-01', recorded: false });
  });

  it('asks for securities named by an unknown number', async () => {
    const p = await plan();
    expect(p.unlinked.map((u) => u.symbol).sort()).toEqual(['7000001', '7000002']);
    expect(p.rows.filter((r) => r.status === 'error').map((r) => r.reason)).toEqual(Array(4).fill('unknownNumber'));
  });

  it('a link is remembered, a new security is created, and the balance matches with opening cash and a transfer', async () => {
    const first = await plan(linked());
    const [short] = first.shortfalls;
    expect(short).toMatchObject({ shortfall: 1000, salePrice: 1.5, handling: 'manual' });
    const saved = await commitBrokerPlan(env, await plan({ ...linked(), beyond: { [short!.securityId]: { kind: 'transfer', price: 1.35 } }, openingCash: { note: 'opening' } }));
    expect(saved).toMatchObject({ imported: 12, openings: 2, createdSecurities: 1, errors: 0 });

    const ctx = await context();
    expect(ctx.securities.find((s) => s.id === ids.FUND)!.referenceNo).toBe('7000001');
    expect(ctx.securities.find((s) => s.ticker === '7000002')).toMatchObject({ referenceNo: '7000002', currency: 'ILS' });
    const cash = await db.exec('SELECT currency, balance FROM cash_cache WHERE account_id = ? ORDER BY currency', [account.id]);
    // Exactly the file's ending balance.
    expect(cash).toEqual([{ currency: 'ILS', balance: 4975 }, { currency: 'USD', balance: 92.5 }]);

    const again = await plan();
    expect(again.counts).toMatchObject({ ready: 0, error: 0, duplicate: 12, excluded: 1 });
    expect(again.openingCash!.recorded).toBe(true);
    expect(compareBroker(await file(), ctx).lines.map((l) => l.status)).toEqual(Array(12).fill('match'));

    await undoImportBatch(env, saved.batchId);
    expect(await loadTransactions(db)).toHaveLength(0);
    expect((await loadSecurityRows(db)).some((s) => s.ticker === '7000002')).toBe(false);
  });

  it('equal rows in another account are not duplicates', async () => {
    await commitBrokerPlan(env, await plan(linked()));
    const other = { id: await createAccount(env, { name: 'Other', color: '#3b82f6' }), name: 'Other' };
    expect(planBroker(await file(), { ...(await context()), account: other }).counts.duplicate).toBe(0);
  });

  it('an amount that is not quantity × price is not loaded', async () => {
    const rows = ROWS.map((r): Row => (r[3] === 'AAA' ? [...r.slice(0, 8), -250, 0] as unknown as Row : r));
    const p = planBroker(await readBrokerFile(fileBytes(rows), 'x.xlsx'), await context(), linked());
    expect(p.rows.find((r) => r.file.symbol === 'AAA')).toMatchObject({ status: 'error', reason: 'amountMismatch' });
  });

  it('the account is found by the number in the file name; another workbook is refused', async () => {
    const accounts = [{ id: 1, accountNumber: '1234567' }, { id: 2, accountNumber: null }];
    expect(accountOfFile(await file(), accounts)?.id).toBe(1);
    const book = utils.book_new();
    utils.book_append_sheet(book, utils.aoa_to_sheet([['a', 'b']]), 'S');
    expect((await readBrokerFile(write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer, 'x.xlsx')).problem).toBe('notBrokerFile');
  });
});
