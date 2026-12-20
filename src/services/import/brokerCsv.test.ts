import { beforeEach, describe, expect, it } from 'vitest';
import type { DbClient } from '../../db/client';
import { openMemoryDb } from '../../db/testing/memoryDb';
import { loadTransactions } from '../../db/repositories/read';
import { loadSecurityRows } from '../appData';
import type { ServiceEnv } from '../core';
import { createAccount } from '../accounts';
import { createSecurity } from '../securities';
import { saveTransaction } from '../transactions';
import { parseBrokerFile, planBroker, suggestedTransferPrice, type BrokerChoices } from './brokerCsv';
import { commitBrokerPlan } from './commit';
import { compareBroker, type CompareLine } from './compareBroker';
import { undoImportBatch } from './undo';

// Invented trades in the broker's layout.
const ROWS = [
  '2025-12-31,U***00001,FX Translations P&L,Adjustment,-,-,-,-,-1.2,-,-1.2',
  '2025-12-17,U***00001,BBB INC,Buy,BBB,15.0,20.5,USD,-307.5,-2.0,-309.5',
  '2025-12-17,U***00001,BBB INC,Buy,BBB,65.0,20.4,USD,-1326.0,-,-1326.0',
  '2025-12-16,U***00001,CCC INC,Sell,CCC,-10.0,50.0,USD,500.0,-2.0,498.0',
  '2025-12-11,U***00001,AAA INC,Sell,AAA,-16.0,110.0,USD,1760.0,-2.0,1758.0',
  '2025-12-04,U***00001,AAA INC,Buy,AAA,16.0,100.0,USD,-1600.0,-2.0,-1602.0',
  '2025-12-03,U***00001,ZZZ INC,Buy,ZZZ,1.0,10.0,USD,-10.0,-,-10.0',
  '2025-12-02,U***00001,AAA 19DEC25 120 C,Buy,AAA   251219C00120000,1.0,2.0,USD,-200.0,-1.0,-201.0',
  '2025-12-01,U***00001,Electronic Fund Transfer,Deposit,-,-,-,-,5000.0,-,5000.0',
  '2025-11-25,U***00001,Net Amount in Base from Forex Trade: -2.5 ILS.USD,Forex Trade Component,ILS.USD,-2.5,0.31,USD,0.001,-,0.001',
  '2025-11-20,U***00001,Net Amount in Base from Forex Trade: 300 USD.ILS,Forex Trade Component,USD.ILS,300.0,3.325,ILS,-0.4,-3.06,-0.4',
  '2025-11-19,U***00001,Electronic Fund Transfer,Deposit,-,-,-,-,301.5,-,301.5',
];
// 5000 + 300 + 0.775 − 3.06 − 201 − 10 − 1602 + 1758 + 498 − 1326 − 309.5
const ENDING = '4105.215';
const fileOf = (rows: string[], ending = ENDING, base = 'USD') =>
  [
    'Statement,Header,Field Name,Field Value',
    'Statement,Data,Period,"November 19, 2025 - December 31, 2025"',
    'Summary,Header,Field Name,Field Value',
    `Summary,Data,Base Currency,${base}`,
    'Summary,Data,Starting Cash,0.0',
    `Summary,Data,Ending Cash,${ending}`,
    'Transaction History,Header,Date,Account,Description,Transaction Type,Symbol,Quantity,Price,Price Currency,Gross Amount ,Commission,Net Amount',
    ...rows.map((r) => `Transaction History,Data,${r}`),
  ].join('\n') + '\n';

describe('Interactive Brokers statement', () => {
  let db: DbClient;
  let env: ServiceEnv;
  let account: { id: number; name: string };
  const ids: Record<string, number> = {};
  beforeEach(async () => {
    db = await openMemoryDb();
    env = { db, clock: () => new Date('2026-12-16T10:00:00Z') };
    account = { id: await createAccount(env, { name: 'Broker', color: '#3b82f6' }), name: 'Broker' };
    for (const ticker of ['AAA', 'BBB', 'CCC']) {
      ids[ticker] = await createSecurity(env, { name: ticker, ticker, exchange: 'NYSE', isCustom: false, currency: 'USD', securityType: 'STOCK' });
    }
  });
  const plan = async (text = fileOf(ROWS), choices: BrokerChoices = {}) =>
    planBroker(await parseBrokerFile(text, 'ib.csv'), { account, securities: await loadSecurityRows(db), transactions: await loadTransactions(db) }, choices);
  const bySymbol = (p: Awaited<ReturnType<typeof plan>>, s: string) => p.rows.filter((r) => r.file.symbol === s);

  it('reads every kind of row and says why the others are not loaded', async () => {
    const p = await plan();
    expect(p.counts).toEqual({ ready: 8, error: 3, duplicate: 0, excluded: 1, skipped: 0 });
    expect(bySymbol(p, 'CCC')[0]).toMatchObject({ status: 'error', reason: 'noHolding', available: 0 });
    expect(bySymbol(p, 'ZZZ')[0]).toMatchObject({ status: 'error', reason: 'unknownSecurityBroker' });
    expect(bySymbol(p, 'AAA   251219C00120000')[0]).toMatchObject({ status: 'error', reason: 'brokerOption' });
    expect(bySymbol(p, 'AAA').map((r) => r.txs[0])).toMatchObject([
      { type: 'BUY', quantity: 16, price: 100, commission: 2 },
      { type: 'SELL', quantity: 16, price: 110, commission: 2 },
    ]);
  });

  it('a deposit converted from shekels is a shekel deposit; the totals match the ending cash', async () => {
    const p = await plan();
    const [first, second] = p.rows.filter((r) => r.file.type === 'Deposit');
    expect(first!.txs[0]).toMatchObject({ currency: 'ILS', amount: 1000 }); // 300 × 3.325 + 2.5
    expect(second!.txs[0]).toMatchObject({ currency: 'USD', amount: 5000 });
    expect(bySymbol(p, 'USD.ILS')[0]!.txs).toMatchObject([
      { type: 'FX_CONVERSION', fxFromCurrency: 'ILS', fxFromAmount: 997.5, fxToAmount: 300, fxRateIlsPerUsd: 3.325 },
      { type: 'FEE', currency: 'USD', amount: 3.06 },
    ]);
    expect(p.cashChange.ILS).toBe(0);
    expect(p.cashCheck!.ok).toBe(true);
    expect((await plan(fileOf(ROWS, '9999'))).cashCheck!.ok).toBe(false);
  });

  it('a conversion that no deposit matches leaves the deposit for manual handling', async () => {
    const p = await plan(fileOf(ROWS.map((r) => r.replace('-,301.5,-,301.5', '-,900.0,-,900.0'))));
    expect(p.rows.find((r) => r.file.date === '2025-11-19')).toMatchObject({ status: 'error', reason: 'depositCurrency' });
  });

  it('a second import loads nothing again, and an undo removes the first', async () => {
    const first = await commitBrokerPlan(env, await plan());
    expect(first).toMatchObject({ imported: 8, errors: 3, duplicates: 0 });
    expect(await loadTransactions(db)).toHaveLength(9); // the conversion's commission is a fee of its own
    expect((await plan()).counts).toMatchObject({ ready: 0, duplicate: 8, error: 3 });
    await undoImportBatch(env, first.batchId);
    expect(await loadTransactions(db)).toHaveLength(0);
    expect((await plan()).counts.ready).toBe(8);
  });

  it('transactions entered by hand are recognised, one for one, also as the total of several executions', async () => {
    const buy = (ticker: string, tradeDate: string, quantity: number, price: number) =>
      saveTransaction(env, { accountId: account.id, type: 'BUY', tradeDate, tradeTime: '17:30', securityId: ids[ticker]!, quantity, price, commission: 2 });
    await buy('AAA', '2025-12-04', 16, 100);
    await buy('BBB', '2025-12-17', 80, 20.42);
    const p = await plan();
    expect(bySymbol(p, 'AAA').map((r) => r.status)).toEqual(['duplicate', 'ready']);
    expect(bySymbol(p, 'BBB').map((r) => r.reason)).toEqual(['probableDuplicate', 'probableDuplicate']);
    const twice = await plan(fileOf([ROWS[5]!, ROWS[5]!]));
    expect(twice.rows.map((r) => r.status)).toEqual(['duplicate', 'ready']);
    const ticked = await plan(fileOf([ROWS[5]!]), { include: { 0: true } });
    expect(ticked.rows[0]).toMatchObject({ status: 'ready', warnings: ['probableDuplicate'] });
  });

  it('a sale beyond the holding is an error, or a short sale when the owner says so', async () => {
    await commitBrokerPlan(env, await plan());
    const p = await plan(undefined, { beyond: { [ids.CCC!]: { kind: 'short' } } });
    expect(p.shortfalls).toMatchObject([{ securityId: ids.CCC, shortfall: 10, firstDate: '2025-12-16', handling: 'short', salePrice: 50 }]);
    expect(p.counts).toMatchObject({ ready: 1, error: 2, duplicate: 8 });
    expect(p.cashChange.USD).toBe(498);
    expect(await commitBrokerPlan(env, p)).toMatchObject({ imported: 1 });
    expect((await db.exec('SELECT quantity, avg_cost FROM holdings_cache WHERE security_id = ?', [ids.CCC!]))[0]).toMatchObject({ quantity: -10, avg_cost: 50 });
    expect((await plan()).shortfalls).toEqual([]);
  });

  it('by default a sale without a purchase is marked short, and a past purchase added later settles it', async () => {
    const defaults = { heldNote: 'held' };
    const p = await plan(undefined, { defaults });
    expect(p.shortfalls).toMatchObject([{ handling: 'short', oversold: true }]);
    expect([p.openings, p.rows.filter((r) => r.txs[0]?.isShort).map((r) => r.securityId)]).toEqual([[], [ids.CCC]]);
    const manual = await plan(undefined, { defaults, beyond: { [ids.CCC!]: { kind: 'manual' } } });
    expect(manual.shortfalls[0]!.handling).toBe('manual');

    await commitBrokerPlan(env, p);
    await saveTransaction(env, { accountId: account.id, tradeDate: '2000-01-01', type: 'BUY', securityId: ids.CCC!, quantity: 10, price: 45, currency: 'USD', isOpening: true });
    expect(await db.exec('SELECT quantity FROM holdings_cache WHERE security_id = ?', [ids.CCC!])).toEqual([]);
  });

  it('shares transferred in get an opening position at the price given, without touching cash', async () => {
    const [found] = (await plan()).shortfalls;
    expect([found!.handling, suggestedTransferPrice(found!.salePrice)]).toEqual(['manual', 45]);
    expect((await plan(undefined, { beyond: { [ids.CCC!]: { kind: 'transfer', price: null } } })).counts.error).toBe(3);
    const p = await plan(undefined, { beyond: { [ids.CCC!]: { kind: 'transfer', price: 45, note: 'n' } } });
    expect(p.openings).toMatchObject([{ type: 'BUY', tradeDate: '2000-01-01', quantity: 10, price: 45, isOpening: true, notes: 'n' }]);
    expect(p.counts).toMatchObject({ ready: 9, error: 2 });
    const saved = await commitBrokerPlan(env, p);
    expect(saved).toMatchObject({ imported: 9, openings: 1 });
    expect((await plan()).counts).toMatchObject({ ready: 0, duplicate: 9, error: 2 });
    await undoImportBatch(env, saved.batchId);
    expect(await loadTransactions(db)).toHaveLength(0);
  });

  it('a purchase entered as transferred in lets the sale in on the next import', async () => {
    await commitBrokerPlan(env, await plan());
    await saveTransaction(env, { accountId: account.id, type: 'BUY', tradeDate: '2025-11-18', securityId: ids.CCC!, quantity: 10, price: 40, isOpening: true });
    expect((await plan()).counts).toMatchObject({ ready: 1, error: 2, duplicate: 8 });
  });

  it('ignored rows are neither loaded nor errors', async () => {
    const before = await plan();
    const hash = bySymbol(before, 'ZZZ')[0]!.hash;
    const p = await plan(undefined, { ignored: new Set([hash]) });
    expect(bySymbol(p, 'ZZZ')[0]).toMatchObject({ status: 'skipped', reason: 'ignored', selectable: false });
    expect(p.counts).toEqual({ ready: 8, error: 2, duplicate: 0, excluded: 1, skipped: 1 });
  });

  describe('comparison with the system', () => {
    const compare = async (text = fileOf(ROWS)) =>
      compareBroker(await parseBrokerFile(text, 'ib.csv'), { account, securities: await loadSecurityRows(db), transactions: await loadTransactions(db) });
    const lineOf = (lines: CompareLine[], ticker: string) =>
      lines.filter((l) => (l.file ?? l.system)?.securityId === ids[ticker]);

    it('everything loaded matches; what was not loaded is only in the file', async () => {
      await commitBrokerPlan(env, await plan());
      const c = await compare();
      expect(c).toMatchObject({ from: '2025-11-19', to: '2025-12-31' });
      expect(c.lines.filter((l) => l.status === 'match')).toHaveLength(9);
      expect(c.lines.filter((l) => l.status !== 'match').map((l) => [l.status, l.symbol, l.reason])).toEqual([
        ['onlyFile', 'AAA   251219C00120000', 'brokerOption'],
        ['onlyFile', 'ZZZ', 'unknownSecurityBroker'],
        ['onlyFile', 'CCC', undefined],
      ]);
    });

    it('names what differs, also for a nearby date, another quantity and the total of several executions', async () => {
      const add = (d: Partial<Parameters<typeof saveTransaction>[1]>) =>
        saveTransaction(env, { accountId: account.id, type: 'BUY', tradeDate: '2025-12-04', ...d } as Parameters<typeof saveTransaction>[1]);
      await add({ securityId: ids.AAA!, quantity: 16, price: 101, commission: 2 });
      await add({ type: 'SELL', tradeDate: '2025-12-12', securityId: ids.AAA!, quantity: 16, price: 110, commission: 3 });
      await add({ tradeDate: '2025-12-17', securityId: ids.BBB!, quantity: 80, price: 20.41875, commission: 2 });
      await add({ tradeDate: '2025-12-10', securityId: ids.CCC!, quantity: 7, price: 45 });
      await add({ tradeDate: '2025-10-01', securityId: ids.CCC!, quantity: 1, price: 45 }); // before the file
      const { lines } = await compare();
      expect(lineOf(lines, 'AAA').map((l) => [l.status, l.differences])).toEqual([
        ['different', ['price']],
        ['different', ['date', 'commission']],
      ]);
      expect(lineOf(lines, 'BBB')).toMatchObject([{ status: 'match', executions: 2, file: { quantity: 80 } }]);
      expect(lineOf(lines, 'CCC').map((l) => l.status)).toEqual(['onlySystem', 'onlyFile']);
    });

    it('a deposit of another amount on the same day is a difference, and each transaction answers once', async () => {
      await saveTransaction(env, { accountId: account.id, type: 'DEPOSIT', tradeDate: '2025-12-01', currency: 'USD', amount: 4900 });
      const deposits = (await compare()).lines.filter((l) => l.type === 'DEPOSIT');
      expect(deposits.map((l) => [l.status, l.differences])).toEqual([
        ['onlyFile', []],
        ['different', ['amount']],
      ]);
    });
  });

  it('refuses other files', async () => {
    expect((await parseBrokerFile('a,b\n1,2\n')).problem).toBe('notBrokerFile');
    expect((await parseBrokerFile(fileOf(ROWS, '1', 'EUR'))).problem).toBe('unsupportedBase');
    expect((await parseBrokerFile(fileOf([ROWS[1]!, ROWS[1]!.replace('00001', '00002')]))).problem).toBe('severalAccounts');
  });
});
