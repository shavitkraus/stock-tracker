// Transactions file import (spec §12.2 as amended by SPEC_ADDENDUM §C) with synthetic CSV;
// commit and undo against in-memory SQLite.
import { beforeEach, describe, expect, it } from 'vitest';
import type { DbClient } from '../../db/client';
import { loadTransactions } from '../../db/repositories/read';
import { openMemoryDb } from '../../db/testing/memoryDb';
import { createAccount } from '../accounts';
import { loadAppData } from '../appData';
import type { ServiceEnv } from '../core';
import { createSecurity } from '../securities';
import { saveTransaction } from '../transactions';
import { commitTransactionsPlan, ImportNotReadyError } from './commit';
import { commissionNeedsReview, parseTransactionsFile, planTransactions, type TxChoices, type TxPlan } from './transactionsCsv';
import { dec } from '../../domain/money';
import { listImportBatches, undoImportBatch } from './undo';

const HEADER = 'תאריך,שעה,חשבון,סוג פעולה,נייר ערך,טיקר,כמות,מחיר,סכום,מטבע';
// Newest first, like the existing system's export. Index in comments.
const LINES = [
  '10/11/2026,10:00,Main,מכירת נייר ערך,"Nvidia, Inc.",NVDA,10,120,1197.5,USD', // 0 sell, commission 2.50, closes NVDA
  '05/11/2026,09:00,Main,מכירת נייר ערך,,,,,500,USD', // 1 needs classification
  '03/11/2026,12:00,Main,עדכון חשבון,,,,,,ILS', // 2 account update: balances
  '02/11/2026,15:50,Main,הוראת Stop Loss,"Nvidia, Inc.",NVDA,10,90,,USD', // 3 stop loss (same minute as the buy)
  '02/11/2026,15:50,Main,קניית נייר ערך,"Nvidia, Inc.",NVDA,10,100,1002,USD', // 4 buy, commission 2.00
  '01/11/2026,11:00,Main,מכירת נייר ערך,Apple,AAPL,5,200,998,USD', // 5 sell without a buy: incomplete history
  '01/11/2026,10:00,Main,קניית נייר ערך,Option,YOS,1,-1,1,USD', // 6 option pseudo-security: excluded
  '31/10/2026,10:00,Main,הפקדת כסף,,,,2000,2000,USD', // 7 deposit
  '30/10/2026,10:00,Main,קניית נייר ערך,Microsoft,MSFT,1,100,150,USD', // 8 commission 50: review
  '29/10/2026,10:00,Main,קניית נייר ערך,Unknown,ZZZZ,1,10,12,USD', // 9 unknown security
];
const FILE = '﻿' + [HEADER, ...LINES].join('\n') + '\n';

const CHOICES: TxChoices = {
  classification: { 1: 'WITHDRAWAL' },
  balances: { 2: { ils: 0, usd: 1000 } },
  commissionOk: { 8: true },
  opening: {}, // filled once the security id is known
};

let db: DbClient;
let env: ServiceEnv;
let ids: { nvda: number; aapl: number; msft: number };

beforeEach(async () => {
  db = await openMemoryDb();
  env = { db, clock: () => new Date('2026-12-03T10:00:00Z') };
  const sec = (ticker: string) => createSecurity(env, { name: ticker, ticker, exchange: 'NASDAQ', currency: 'USD', securityType: 'STOCK' });
  ids = { nvda: await sec('NVDA'), aapl: await sec('AAPL'), msft: await sec('MSFT') };
});

async function plan(choices: TxChoices = {}, today = '2026-11-15'): Promise<TxPlan> {
  const data = await loadAppData(env);
  return planTransactions(await parseTransactionsFile(FILE, 'tx.csv'), { ...data, today }, choices);
}
const row = (p: TxPlan, index: number) => p.rows.find((r) => r.index === index)!;
const fullChoices = (): TxChoices => ({ ...CHOICES, opening: { [`Main|${ids.aapl}`]: { date: '2026-10-31', quantity: 5, price: 150 } } });

describe('planTransactions', () => {
  it('reads every row and processes oldest first (same minute: buy before its stop loss)', async () => {
    const p = await plan();
    expect(p.rows).toHaveLength(10);
    expect(p.rows.map((r) => r.index)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
    expect(p.newAccounts).toEqual([{ name: 'Main', create: true }]);
  });

  it('reads the log\'s own export, whose amount column is "סכום כולל"', async () => {
    const exported = FILE.replace(HEADER, HEADER.replace(',סכום,', ',סכום כולל,'));
    const parsed = await parseTransactionsFile(exported, 'log.csv');
    expect(parsed.missingColumns).toEqual([]);
    expect(planTransactions(parsed, { ...(await loadAppData(env)), today: '2026-11-15' }).rows.map((r) => r.tx?.amount ?? r.tx?.commission)).toEqual((await plan()).rows.map((r) => r.tx?.amount ?? r.tx?.commission));
  });

  it('excludes option pseudo-securities and reports unknown securities', async () => {
    const p = await plan();
    expect(row(p, 6)).toMatchObject({ status: 'excluded', reason: 'option' });
    expect(row(p, 9)).toMatchObject({ status: 'error', reason: 'unknownSecurity' });
  });

  it('derives the commission from the amount and flags implausible ones', async () => {
    const p = await plan();
    expect(row(p, 4).derivedCommission).toBe(2);
    expect(row(p, 0).derivedCommission).toBe(2.5);
    expect(row(p, 8)).toMatchObject({ derivedCommission: 50, commissionFlag: true, status: 'needsInput', needs: ['commissionReview'] });
    expect(commissionNeedsReview(dec(-0.01), dec(100))).toBe(true);
    expect(commissionNeedsReview(dec(6), dec(100))).toBe(false);
    expect(commissionNeedsReview(dec(6.01), dec(100))).toBe(true);
  });

  it('asks for classification, balances and the opening position; prefills the stop-loss expiry', async () => {
    const p = await plan();
    expect(row(p, 1).needs).toEqual(['classification']);
    expect(row(p, 2).needs).toEqual(['balances']);
    expect(row(p, 3)).toMatchObject({ status: 'ready', expiry: '2026-12-02' });
    expect(p.incomplete).toEqual([
      expect.objectContaining({ accountName: 'Main', securityId: ids.aapl, shortfall: 5, firstDate: '2026-11-01', suggestedDate: '2000-01-01' }),
    ]);
    expect(row(p, 5).needs).toEqual(['opening']);
    expect(p.ready).toBe(false);
    expect(p.recon).toMatchObject({ rowsRead: 10, needingInput: 4, skipped: 2 });

    const withExpiry = await plan({ expiry: { 3: '2026-10-01' } });
    expect(row(withExpiry, 3).needs).toEqual(['expiry']);
  });

  it('becomes ready once every input is given, with positions and cash in the reconciliation', async () => {
    const p = await plan(fullChoices());
    expect(p.ready).toBe(true);
    expect(p.recon).toMatchObject({ toImport: 8, openings: 1, needingInput: 0, ordersCancelled: 1 });
    expect(row(p, 3).orderOutcome).toBe('CANCELLED');
    expect(p.recon.positions.map((x) => [x.securityId, x.quantity.toNumber()])).toEqual([[ids.msft, 1]]);
    // Reset to 1,000 USD on 03/11, then −500 withdrawal and +1,197.50 sale.
    expect(p.recon.cash[0]!.cash.USD.toNumber()).toBe(1697.5);
  });

  it('suggests the missing purchase: 2000-01-01, 10 % under the sale price; by default the sale is short', async () => {
    const asked = await plan(CHOICES);
    const [item] = asked.incomplete;
    const sale = asked.rows.find((r) => r.tx?.type === 'SELL' && r.securityId === ids.aapl)!.tx!;
    expect(item).toMatchObject({ suggestedDate: '2000-01-01', shortfall: 5, suggestedPrice: Math.round(sale.price! * 0.9 * 1e6) / 1e6 });
    const p = await plan({ ...CHOICES, assumeShort: true });
    expect(p.recon).toMatchObject({ openings: 0, needingInput: 0 });
    expect(p.incomplete[0]!.choice).toBe('SHORT');
    await commitTransactionsPlan(env, p);
    expect((await loadTransactions(db)).filter((t) => t.isShort)).toMatchObject([{ type: 'SELL', securityId: ids.aapl }]);
  });

  it('rejects an opening position dated too late or too small, and can skip the security', async () => {
    const key = `Main|${ids.aapl}`;
    const late = await plan({ ...CHOICES, opening: { [key]: { date: '2026-11-01', quantity: 5, price: 150 } } });
    expect(late.incomplete[0]!.problem).toBe('dateTooLate');
    const small = await plan({ ...CHOICES, opening: { [key]: { date: '2026-10-31', quantity: 4, price: 150 } } });
    expect(small.incomplete[0]!.problem).toBe('stillNegative');
    const skip = await plan({ ...CHOICES, opening: { [key]: 'SKIP' } });
    expect(row(skip, 5)).toMatchObject({ status: 'skipped', reason: 'securitySkipped' });
    expect(skip.ready).toBe(true);
  });

  it('lets the owner skip rows and declines account creation', async () => {
    const p = await plan({ ...fullChoices(), include: { 1: false }, balances: { 2: 'SKIP' } });
    expect(row(p, 1)).toMatchObject({ status: 'skipped', reason: 'unticked' });
    expect(row(p, 2)).toMatchObject({ status: 'skipped', reason: 'ownerSkipped' });
    const noAccount = await plan({ ...fullChoices(), createAccount: { Main: false } });
    expect(noAccount.rows.filter((r) => r.status === 'ready')).toHaveLength(0);
    expect(noAccount.ready).toBe(false);
  });

  it('marks probable duplicates of existing transactions and skips them by default', async () => {
    const acc = await createAccount(env, { name: 'Main' });
    await saveTransaction(env, { accountId: acc, tradeDate: '2026-10-31', type: 'DEPOSIT', currency: 'USD', amount: 2000 });
    const p = await plan(fullChoices());
    expect(p.newAccounts).toEqual([]);
    expect(row(p, 7)).toMatchObject({ status: 'duplicate', reason: 'probableDuplicate', selectable: true });
    const included = await plan({ ...fullChoices(), include: { 7: true } });
    expect(row(included, 7).status).toBe('ready');
  });
});

describe('commit and undo', () => {
  it('imports in one write: account, opening position, orphan order cancelled; re-import adds nothing', async () => {
    const result = await commitTransactionsPlan(env, await plan(fullChoices()));
    expect(result).toMatchObject({ imported: 8, openings: 1, createdAccounts: ['Main'] });
    expect(result.cancelledOrderIds).toHaveLength(1);

    const txs = await loadTransactions(db);
    expect(txs).toHaveLength(9);
    expect(txs.every((t) => t.importBatchId === result.batchId)).toBe(true);
    const order = txs.find((t) => t.type === 'STOP_LOSS')!;
    expect(order).toMatchObject({ orderStatus: 'CANCELLED', orderExpiryDate: '2026-12-02' });
    const opening = txs.find((t) => t.isOpening)!;
    expect(opening).toMatchObject({ securityId: ids.aapl, quantity: 5, price: 150, sourceHash: null });
    expect(txs.find((t) => t.type === 'WITHDRAWAL')).toMatchObject({ amount: 500, currency: 'USD' });
    expect(txs.find((t) => t.securityId === ids.msft)).toMatchObject({ commission: 50, amount: 100 });
    expect(txs.filter((t) => t.sourceHash).every((t) => /^[0-9a-f]{64}$/.test(t.sourceHash!))).toBe(true);

    const data = await loadAppData(env);
    expect(data.holdings.map((h) => [h.securityId, h.quantity.toNumber()])).toEqual([[ids.msft, 1]]);
    expect(data.cash.get(data.accounts[0]!.id)!.USD.toNumber()).toBe(1697.5);

    const again = await plan(fullChoices());
    expect(again.rows.filter((r) => r.status === 'duplicate' && r.reason === 'alreadyImported')).toHaveLength(8);
    expect(again.recon.toImport).toBe(0);
    expect(again.ready).toBe(false);
    await expect(commitTransactionsPlan(env, again)).rejects.toBeInstanceOf(ImportNotReadyError);

    const [batch] = await listImportBatches(db);
    expect(batch).toMatchObject({ kind: 'transactions', rowsTotal: 10, rowsImported: 8, transactions: 9 });
  });

  it('undo deletes the batch transactions newest first and the account it created', async () => {
    const { batchId } = await commitTransactionsPlan(env, await plan(fullChoices()));
    const result = await undoImportBatch(env, batchId);
    expect(result).toEqual({ deletedTransactions: 9, deletedSecurities: 0, keptSecurities: 0, deletedAccounts: 1, restoredOrders: 0 });
    expect(await loadTransactions(db)).toHaveLength(0);
    expect(await db.exec('SELECT * FROM accounts')).toHaveLength(0);
    const [batch] = await listImportBatches(db);
    expect(batch!.undoneAt).not.toBeNull();
    expect((batch!.report!.undo as { deletedTransactions: number }).deletedTransactions).toBe(9);
    // After the undo the file can be imported again.
    expect((await plan(fullChoices())).ready).toBe(true);
  });
});

// ------------------------------------------------------------------ review findings (M2 fixes)

describe('review fixes', () => {
  const file = (...lines: string[]) => '﻿' + [HEADER, ...lines].join('\n') + '\n';
  const planOf = async (text: string, choices: TxChoices = {}, today = '2026-11-15') =>
    planTransactions(await parseTransactionsFile(text, 'x.csv'), { ...(await loadAppData(env)), today }, choices);

  /** Main account holding 10 NVDA with an ACTIVE stop for all 10 (entered before the import). */
  async function existingPosition() {
    const acc = await createAccount(env, { name: 'Main' });
    await saveTransaction(env, { accountId: acc, tradeDate: '2026-10-01', type: 'BUY', securityId: ids.nvda, quantity: 10, price: 100 });
    const order = await saveTransaction(env, {
      accountId: acc,
      tradeDate: '2026-10-02',
      type: 'STOP_LOSS',
      securityId: ids.nvda,
      quantity: 10,
      price: 90,
      orderExpiryDate: '2026-12-31',
    });
    return { acc, orderId: order.id };
  }
  const orderRow = async (id: number) => (await loadTransactions(db)).find((t) => t.id === id)!;

  it('finding 1/8: undo restores a pre-existing stop the import cancelled; the preview predicts it', async () => {
    const { orderId } = await existingPosition();
    const text = file('10/11/2026,10:00,Main,מכירת נייר ערך,Nvidia,NVDA,10,120,1197.5,USD');
    const p = await planOf(text);
    expect(p.existingOrders).toEqual([{ orderId, accountName: 'Main', securityId: ids.nvda, action: 'CANCEL', from: 10, to: 10 }]);
    expect(p.recon).toMatchObject({ existingOrdersCancelled: 1, existingOrdersReduced: 0 });

    const result = await commitTransactionsPlan(env, p);
    expect(result).toMatchObject({ cancelledOrderIds: [orderId], reducedOrders: [], changedExistingOrders: 1 });
    expect(await orderRow(orderId)).toMatchObject({ orderStatus: 'CANCELLED', quantity: 10 });
    const [batch] = await listImportBatches(db);
    expect(batch!.report!.ordersBefore).toEqual([{ orderId, before: { orderStatus: 'ACTIVE', quantity: 10 } }]);

    const undo = await undoImportBatch(env, result.batchId);
    expect(undo).toMatchObject({ deletedTransactions: 1, restoredOrders: 1 });
    expect(await orderRow(orderId)).toMatchObject({ orderStatus: 'ACTIVE', quantity: 10 });
    const data = await loadAppData(env);
    expect(data.holdings.map((h) => h.quantity.toNumber())).toEqual([10]);
  });

  it('finding 1/8: a partial sell reduces the pre-existing stop; reported, predicted and restored by undo', async () => {
    const { orderId } = await existingPosition();
    const text = file('10/11/2026,10:00,Main,מכירת נייר ערך,Nvidia,NVDA,4,120,477.5,USD');
    const p = await planOf(text);
    expect(p.existingOrders).toEqual([{ orderId, accountName: 'Main', securityId: ids.nvda, action: 'REDUCE', from: 10, to: 6 }]);
    const result = await commitTransactionsPlan(env, p);
    expect(result.reducedOrders).toEqual([{ orderId, from: 10, to: 6 }]);
    expect(result.changedExistingOrders).toBe(1);
    expect(await orderRow(orderId)).toMatchObject({ orderStatus: 'ACTIVE', quantity: 6 });
    const [batch] = await listImportBatches(db);
    expect(batch!.report!.reducedOrders).toEqual([{ orderId, from: 10, to: 6 }]);

    await undoImportBatch(env, result.batchId);
    expect(await orderRow(orderId)).toMatchObject({ orderStatus: 'ACTIVE', quantity: 10 });
  });

  it('finding 8: an imported stop reduced by a later partial sell is predicted as REDUCED', async () => {
    const text = file(
      '10/11/2026,10:00,Main,מכירת נייר ערך,Nvidia,NVDA,4,120,477.5,USD',
      '02/11/2026,15:50,Main,הוראת Stop Loss,Nvidia,NVDA,10,90,,USD',
      '02/11/2026,15:50,Main,קניית נייר ערך,Nvidia,NVDA,10,100,1002,USD',
      '01/11/2026,10:00,Main,הפקדת כסף,,,,2000,2000,USD',
    );
    const p = await planOf(text);
    const stop = p.rows.find((r) => r.fileType === 'STOP_LOSS')!;
    expect(stop).toMatchObject({ status: 'ready', orderOutcome: 'REDUCED', orderFinalQuantity: 6 });
    expect(p.recon).toMatchObject({ ordersActive: 0, ordersReduced: 1, ordersCancelled: 0 });
    const result = await commitTransactionsPlan(env, p);
    expect(result.reducedOrders).toEqual([{ orderId: expect.any(Number), from: 10, to: 6 }]);
    expect(result.changedExistingOrders).toBe(0);
  });

  it('finding 2: ILS prices in the file are stored in agorot for an ILA security; commission from money values', async () => {
    const teva = await createSecurity(env, { name: 'Teva', ticker: 'TEVA', exchange: 'TASE', currency: 'ILA', securityType: 'STOCK' });
    const text = file(
      '03/11/2026,10:00,Main,הוראת Stop Loss,Teva,TEVA,10,90,,ILS',
      '02/11/2026,10:00,Main,קניית נייר ערך,Teva,TEVA,10,94.5,947,ILS',
    );
    const p = await planOf(text);
    const buy = p.rows.find((r) => r.fileType === 'BUY')!;
    expect(buy.tx).toMatchObject({ securityId: teva, price: 9450, quantity: 10, commission: 2 });
    expect(buy).toMatchObject({ derivedCommission: 2, commissionFlag: false, status: 'ready' });
    expect(p.rows.find((r) => r.fileType === 'STOP_LOSS')!.tx!.price).toBe(9000);
    await commitTransactionsPlan(env, p);
    const data = await loadAppData(env);
    const acc = data.accounts[0]!.id;
    expect(data.cash.get(acc)!.ILS.toNumber()).toBe(-947);
  });

  it('finding 3: a negative derived commission offers only "adjust price" or "skip"', async () => {
    const text = file('02/11/2026,10:00,Main,קניית נייר ערך,Nvidia,NVDA,3,100,299,USD'); // commission −1
    const p = await planOf(text);
    const r0 = p.rows[0]!;
    expect(r0).toMatchObject({ derivedCommission: -1, negativeCommission: true, status: 'needsInput', needs: ['commissionReview'], adjustedPrice: 99.666667 });
    // "Accept" does not resolve it (it would store 0 silently).
    expect((await planOf(text, { commissionOk: { 0: true } })).rows[0]!.status).toBe('needsInput');

    const adjusted = await planOf(text, { commissionFix: { 0: 'ADJUST_PRICE' } });
    expect(adjusted.ready).toBe(true);
    expect(adjusted.rows[0]!.tx).toMatchObject({ price: 99.666667, commission: 0 });
    // Reconciliation: the cash effect is the file amount (to the cent).
    expect(adjusted.recon.cash[0]!.cash.USD.toDecimalPlaces(2).toNumber()).toBe(-299);
    expect(adjusted.recon.positions[0]!.avgCost.toNumber()).toBe(99.666667);

    const skipped = await planOf(text, { commissionFix: { 0: 'SKIP' } });
    expect(skipped.rows[0]).toMatchObject({ status: 'skipped', reason: 'ownerSkipped', selected: false });

    // A positive but large commission keeps the accept tick.
    const large = await planOf(file('02/11/2026,10:00,Main,קניית נייר ערך,Nvidia,NVDA,1,100,150,USD'), { commissionOk: { 0: true } });
    expect(large.rows[0]).toMatchObject({ status: 'ready', commissionFlag: true });
    expect(large.rows[0]!.negativeCommission).toBeUndefined();
  });

  it('finding 4: a prefilled expiry already past (Asia/Jerusalem today) needs a date; a future one is marked', async () => {
    const past = await plan(fullChoices(), '2026-12-03');
    expect(row(past, 3)).toMatchObject({ status: 'needsInput', needs: ['expiry'], expiry: '2026-12-02', expiryPrefilled: true });
    expect(past.ready).toBe(false);
    const set = await plan({ ...fullChoices(), expiry: { 3: '2026-12-02' } }, '2026-12-03');
    expect(row(set, 3)).toMatchObject({ status: 'ready', expiryPrefilled: false });
    expect(set.ready).toBe(true);
    const future = await plan(fullChoices(), '2026-11-15');
    expect(row(future, 3)).toMatchObject({ status: 'ready', expiryPrefilled: true });
  });

  it('finding 5: quantity and price are rounded to 6 dp before the holdings and order checks', async () => {
    const text = file(
      '10/11/2026,10:00,Main,מכירת נייר ערך,Nvidia,NVDA,3,120,357.5,USD',
      '02/11/2026,15:50,Main,הוראת Stop Loss,Nvidia,NVDA,3,90,,USD',
      '02/11/2026,15:50,Main,קניית נייר ערך,Nvidia,NVDA,3.0000000000000004,100.00000000000001,302,USD',
      '01/11/2026,10:00,Main,הפקדת כסף,,,,2000,2000,USD',
    );
    const p = await planOf(text);
    const buy = p.rows.find((r) => r.fileType === 'BUY')!;
    expect(buy.tx).toMatchObject({ quantity: 3, price: 100, commission: 2 });
    // The sell closes the position exactly, so the stop ends cancelled — as the commit does.
    expect(p.rows.find((r) => r.fileType === 'STOP_LOSS')!.orderOutcome).toBe('CANCELLED');
    expect(p.recon.positions).toEqual([]);
    const result = await commitTransactionsPlan(env, p);
    expect(result.cancelledOrderIds).toHaveLength(1);
  });

  it('finding 6: an opening position on an ILA security is stored in agorot as entered', async () => {
    const teva = await createSecurity(env, { name: 'Teva', ticker: 'TEVA', exchange: 'TASE', currency: 'ILA', securityType: 'STOCK' });
    const text = file('02/11/2026,10:00,Main,מכירת נייר ערך,Teva,TEVA,10,95,948,ILS');
    const key = `Main|${teva}`;
    const p = await planOf(text, { opening: { [key]: { date: '2026-10-01', quantity: 10, price: 9000 } } });
    expect(p.ready).toBe(true);
    await commitTransactionsPlan(env, p);
    const opening = (await loadTransactions(db)).find((t) => t.isOpening)!;
    expect(opening).toMatchObject({ price: 9000, quantity: 10 });
  });
});

describe('a ticker on more than one exchange', () => {
  const sec = (exchange: 'TASE' | 'NYSE' | 'NASDAQ', currency: 'ILS' | 'USD') =>
    createSecurity(env, { name: `TEVA ${exchange}`, ticker: 'TEVA', exchange, currency, securityType: 'STOCK' });
  const plan = async (lines: string[]) =>
    planTransactions(await parseTransactionsFile([HEADER, ...lines].join('\n')), await loadAppData(env));
  const buy = (currency: string) => `01/11/2026,,Main,קניית נייר ערך,Teva,TEVA,1,100,100,${currency}`;

  it('takes the Tel Aviv security for shekels and the US one for dollars, in the same file', async () => {
    const tase = await sec('TASE', 'ILS');
    const nyse = await sec('NYSE', 'USD');
    const p = await plan([buy('USD'), buy('ILS')]);
    expect(p.ambiguousTickers).toEqual([]);
    expect(p.rows.map((r) => [r.file.currency, r.securityId, r.status])).toEqual([
      ['ILS', tase, 'ready'],
      ['USD', nyse, 'ready'],
    ]);
  });

  it('still asks when the currency leaves two, or is missing', async () => {
    await sec('TASE', 'ILS');
    await sec('NYSE', 'USD');
    expect((await plan([buy('')])).rows[0]!.needs).toContain('securityChoice');
    await sec('NASDAQ', 'USD');
    const p = await plan([buy('USD')]);
    expect(p.rows[0]!.needs).toContain('securityChoice');
    expect(p.ambiguousTickers[0]!.securityIds).toHaveLength(2);
  });
});
