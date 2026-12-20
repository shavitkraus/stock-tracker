// Securities file import (SPEC_ADDENDUM §B) with synthetic CSV; commit and undo against in-memory SQLite.
import { beforeEach, describe, expect, it } from 'vitest';
import type { DbClient } from '../../db/client';
import { openMemoryDb } from '../../db/testing/memoryDb';
import { createAccount } from '../accounts';
import { loadSecurityRows } from '../appData';
import type { ServiceEnv } from '../core';
import type { MasterFile } from '../master';
import { saveTransaction } from '../transactions';
import { createSecurity, setManualPrice } from '../securities';
import { commitSecuritiesPlan } from './commit';
import { DEFAULT_UPDATE_FIELDS, planSecurities, taseQuoteSymbol, type SecuritiesPlan, type UpdateField } from './securitiesCsv';
import { listImportBatches, undoImportBatch } from './undo';

const HEADER = 'שם,טיקר,מספר בורסה,סוג,בורסה,מטבע,תחום,מחיר נוכחי';
const LINES = [
  '"Teva, Pharma",TEVA,629014 ,מניה,תל אביב,ILS,פארמה,94.5',
  'KSM ETF,KSM.F77,1146570,ETF,תל אביב,ILS,מדד,5.12',
  'Microsoft,MSFT,,מניה,NYSE,USD,טכנולוגיה,539',
  'Nvidia,NVDA,,מניה,USD,USD,שבבים,179.83',
  'HP,HPQ,,מניה,NYSE,USD,,33',
  'HP,HPQ,,מניה,NYSE,USD,מחשבים,30.91',
  'Russell,IWM,,ETF,NYSE,USD,מדד,247.9',
  'Russell,IWM,,ETF,USD,USD,מדד,250.33',
  'Ondas old,OMDS,,מניה,NASDAQ,USD,,0.4197',
  'Ondas,ONDS,,מניה,NASDAQ,USD,רחפנים,8.77',
  'Quantum,QUBT,,אופציה,USD,USD,,21.23',
  'Put,CSP,,אופציה,NYSE,USD,אופציות,1',
  'iShares,CSPX.LN,,ETF,תל אביב,USD,מדד,738.81',
  'Pony,POMY,,מניה,NASDAQ,USD,,9.38',
  'Novo,NOV,,מניה,NYSE,USD,,36.75',
  'Tower,TESM,1082379,מניה,תל אביב,ILS,,632.7',
  'Hamburg,HAM:IUSQ,,ETF,תל אביב,ILS,,34.96',
  'Fund,MTF.F71,"5100   ",קרן נאמנות,תל אביב,ILS,,1.23',
  'Bad,XXX,,מניה,Mars,USD,,1',
];
const FILE = '﻿' + [HEADER, ...LINES].join('\n') + '\n';

const entry = (symbol: string, exchange: MasterFile['securities'][number]['exchange'], etf = false) => ({ symbol, name: `${symbol} Inc`, exchange, etf });
const MASTER: MasterFile = {
  schemaVersion: 1,
  generatedAt: '2026-12-01T00:00:00Z',
  count: 8,
  securities: [
    entry('MSFT', 'NASDAQ'),
    entry('NVDA', 'NASDAQ'),
    entry('HPQ', 'NYSE'),
    entry('IWM', 'NYSE_ARCA', true),
    entry('ONDS', 'NASDAQ'),
    entry('QUBT', 'NASDAQ'),
    entry('PONY', 'NASDAQ'),
    entry('NVO', 'NYSE'),
  ],
};

const byTicker = (plan: SecuritiesPlan, ticker: string) => plan.rows.find((r) => r.draft?.ticker === ticker)!;
const fileRow = (plan: SecuritiesPlan, ticker: string) => plan.rows.filter((r) => r.file.ticker === ticker);

describe('planSecurities with the master list', () => {
  const plan = planSecurities(FILE, { fileName: 'stocks.csv', master: MASTER });

  it('counts every row', () => {
    expect(plan.missingColumns).toEqual([]);
    expect(plan.counts).toMatchObject({ read: 19, new: 14, merged: 3, excluded: 1, error: 1, needsChoice: 0 });
  });

  it('excludes option rows except QUBT, which loads as a stock', () => {
    expect(fileRow(plan, 'CSP')[0]).toMatchObject({ status: 'excluded', reason: 'option' });
    const qubt = byTicker(plan, 'QUBT');
    expect(qubt.status).toBe('new');
    expect(qubt.draft).toMatchObject({ securityType: 'STOCK', exchange: 'NASDAQ' });
    expect(qubt.corrections.map((c) => c.kind)).toEqual(['type', 'exchange']);
  });

  it('corrects exchanges from the master list, including the "USD" exchange', () => {
    expect(byTicker(plan, 'MSFT').draft!.exchange).toBe('NASDAQ');
    expect(byTicker(plan, 'MSFT').corrections).toContainEqual({ kind: 'exchange', from: 'NYSE', to: 'NASDAQ', source: 'master' });
    expect(byTicker(plan, 'NVDA').draft!.exchange).toBe('NASDAQ');
    expect(byTicker(plan, 'NVDA').verified).toBe(true);
    expect(byTicker(plan, 'HPQ').corrections.some((c) => c.kind === 'exchange')).toBe(false);
  });

  it('applies the ticker corrections and merges a collision into the existing row', () => {
    expect(byTicker(plan, 'PONY').corrections[0]).toEqual({ kind: 'ticker', from: 'POMY', to: 'PONY', source: 'rule' });
    expect(byTicker(plan, 'NVO').draft!.exchange).toBe('NYSE');
    expect(byTicker(plan, 'TSEM').draft).toMatchObject({ exchange: 'TASE', quoteSymbol: 'TSEM.TA', currency: 'ILS' });
    const omds = fileRow(plan, 'OMDS')[0]!;
    expect(omds.status).toBe('merged');
    const onds = byTicker(plan, 'ONDS');
    expect(omds.mergedInto).toBe(onds.index);
    expect(onds.price).toBe(8.77);
  });

  it('merges duplicates: HPQ keeps the later row, IWM becomes one NYSE_ARCA row', () => {
    const hpq = fileRow(plan, 'HPQ');
    expect(hpq.map((r) => r.status)).toEqual(['merged', 'new']);
    expect(hpq[1]!.price).toBe(30.91);
    expect(hpq[1]!.draft!.industry).toBe('מחשבים');
    const iwm = fileRow(plan, 'IWM');
    expect(iwm.map((r) => r.status)).toEqual(['merged', 'new']);
    expect(iwm[1]!.draft!.exchange).toBe('NYSE_ARCA');
  });

  it('TASE: prices in ILS, quote symbol for plain-letter stocks and numbered funds; custom listings; trimmed reference no.', () => {
    expect(byTicker(plan, 'TEVA').draft).toMatchObject({ name: 'Teva, Pharma', currency: 'ILS', quoteSymbol: 'TEVA.TA', referenceNo: '629014' });
    expect(byTicker(plan, 'KSM.F77').draft).toMatchObject({ exchange: 'TASE', quoteSymbol: 'KSM-F77.TA', securityType: 'ETF' });
    expect(byTicker(plan, 'MTF.F71').draft).toMatchObject({ securityType: 'FUND', quoteSymbol: 'MTF-F71.TA', referenceNo: '5100' });
    expect(byTicker(plan, 'CSPX.LN').draft).toMatchObject({ exchange: 'OTHER', isCustom: true, quoteSymbol: null, currency: 'USD' });
    expect(byTicker(plan, 'HAM:IUSQ').draft).toMatchObject({ exchange: 'OTHER', isCustom: true, currency: 'ILS' });
    expect(taseQuoteSymbol('TSEM_IS', 'STOCK')).toBeNull();
    expect(taseQuoteSymbol('ENLT', 'ETF')).toBeNull();
  });

  it('funds named by manager and number get the dash form of Yahoo, whatever their type', () => {
    expect(['HRL.F7', 'IBI.f186', 'IS.FF702', 'MORE.S2'].map((x) => taseQuoteSymbol(x, 'FUND'))).toEqual(['HRL-F7.TA', 'IBI-F186.TA', 'IS-FF702.TA', 'MORE-S2.TA']);
    expect(['MTF.F53', 'SI.FF101', 'IBI.3070', 'KSM.TA35', 'MTF.TOPBANK', 'YL.M', 'CSPX.LN'].map((x) => taseQuoteSymbol(x, 'ETF'))).toEqual(Array(7).fill(null));
  });

  it('an existing security without a symbol is offered one; a symbol that is set stays', () => {
    const file = `${HEADER}\nהראל,HRL.F7,,קרן נאמנות,תל אביב,ILS,,39.04`;
    const stored = { id: 9, name: 'הראל', ticker: 'HRL.F7', exchange: 'TASE', isCustom: false, quoteSymbol: null, currency: 'ILS', securityType: 'FUND', industry: null, referenceNo: null, currentPrice: 39.04 };
    expect(planSecurities(file, { existing: [stored] }).rows[0]).toMatchObject({ status: 'update', changes: ['quoteSymbol'] });
    expect(planSecurities(file, { existing: [{ ...stored, quoteSymbol: 'OTHER.TA' }] }).rows[0]!.status).toBe('unchanged');
  });

  it('reports an unknown exchange as an error', () => {
    expect(fileRow(plan, 'XXX')[0]).toMatchObject({ status: 'error', reason: 'unknownExchange' });
  });
});

describe('planSecurities without the master list', () => {
  it('keeps NASDAQ/NYSE as given (not verified) and asks for the exchange of "USD" rows', () => {
    const plan = planSecurities(FILE);
    expect(plan.masterAvailable).toBe(false);
    expect(byTicker(plan, 'HPQ').warnings).toContain('notVerified');
    expect(byTicker(plan, 'HPQ').verified).toBe(false);
    // Exchanges the owner stated in the addendum still apply.
    expect(byTicker(plan, 'MSFT').draft!.exchange).toBe('NASDAQ');
    expect(byTicker(plan, 'IWM').draft!.exchange).toBe('NYSE_ARCA');
    const nvda = fileRow(plan, 'NVDA')[0]!;
    expect(nvda).toMatchObject({ status: 'needsChoice', reason: 'exchangeUnknown', defaultSelected: false });
    expect(plan.counts.needsChoice).toBe(2); // NVDA, QUBT

    const chosen = planSecurities(FILE, { choices: { exchange: { [nvda.index]: 'NASDAQ' } } });
    const row = fileRow(chosen, 'NVDA')[0]!;
    expect(row.status).toBe('new');
    expect(row.corrections).toContainEqual({ kind: 'exchange', from: 'USD', to: 'NASDAQ', source: 'owner' });
  });

  it('reports missing columns', () => {
    expect(planSecurities('שם,טיקר\nA,B\n').missingColumns).toEqual(['סוג', 'בורסה', 'מטבע']);
  });
});

describe('commit and undo', () => {
  let db: DbClient;
  let env: ServiceEnv;
  beforeEach(async () => {
    db = await openMemoryDb();
    env = { db, clock: () => new Date('2026-12-03T10:00:00Z') };
  });

  const selectDefault = (plan: SecuritiesPlan) => new Set(plan.rows.filter((r) => r.defaultSelected).map((r) => r.index));
  const commit = (plan: SecuritiesPlan, fields: readonly UpdateField[] = DEFAULT_UPDATE_FIELDS) =>
    commitSecuritiesPlan(env, plan, { selected: selectDefault(plan), updateFields: new Set(fields) });

  it('creates the securities with manual prices, then a second import changes nothing', async () => {
    const plan = planSecurities(FILE, { fileName: 'stocks.csv', master: MASTER });
    const result = await commit(plan);
    expect(result.created).toBe(14);

    const rows = await loadSecurityRows(db);
    const get = (t: string) => rows.find((s) => s.ticker === t)!;
    expect(rows).toHaveLength(14);
    expect(get('TEVA')).toMatchObject({ exchange: 'TASE', currency: 'ILS', quoteSymbol: 'TEVA.TA', currentPrice: 94.5, priceSource: 'MANUAL' });
    expect(get('KSM.F77')).toMatchObject({ quoteSymbol: 'KSM-F77.TA', priceSource: 'MANUAL', isCustom: false });
    expect(get('CSPX.LN')).toMatchObject({ exchange: 'OTHER', isCustom: true, currentPrice: 738.81 });
    expect(get('IWM')).toMatchObject({ exchange: 'NYSE_ARCA', currentPrice: 250.33 });
    expect(get('HPQ')).toMatchObject({ currentPrice: 30.91, industry: 'מחשבים' });

    const batches = await listImportBatches(db);
    expect(batches[0]).toMatchObject({ kind: 'securities', fileName: 'stocks.csv', rowsTotal: 19, rowsImported: 14 });

    const again = planSecurities(FILE, { master: MASTER, existing: rows });
    expect(again.counts).toMatchObject({ new: 0, update: 0, unchanged: 14 });
    expect((await commit(again)).created).toBe(0);
    expect(await loadSecurityRows(db)).toHaveLength(14);
  });

  it('updates existing securities only in the ticked fields', async () => {
    await commit(planSecurities(FILE, { master: MASTER }));
    const changed = FILE.replace('Microsoft,MSFT,,מניה,NYSE,USD,טכנולוגיה,539', 'Microsoft Corp,MSFT,,מניה,NYSE,USD,תוכנה,545');
    const plan = planSecurities(changed, { master: MASTER, existing: await loadSecurityRows(db) });
    const msft = byTicker(plan, 'MSFT');
    expect(msft.status).toBe('update');
    expect(msft.changes).toEqual(['price', 'industry', 'name']);
    await commit(plan, ['price']);
    const row = (await loadSecurityRows(db)).find((s) => s.ticker === 'MSFT')!;
    expect(row).toMatchObject({ currentPrice: 545, industry: 'טכנולוגיה', name: 'Microsoft' });
  });

  it('undo deletes the created securities that nothing references', async () => {
    const { batchId } = await commit(planSecurities(FILE, { master: MASTER }));
    const teva = (await loadSecurityRows(db)).find((s) => s.ticker === 'TEVA')!;
    const acc = await createAccount(env, { name: 'Main' });
    await saveTransaction(env, { accountId: acc, tradeDate: '2026-12-01', type: 'BUY', securityId: teva.id, quantity: 1, price: 90 });

    const result = await undoImportBatch(env, batchId);
    expect(result).toMatchObject({ deletedSecurities: 13, keptSecurities: 1 });
    expect((await loadSecurityRows(db)).map((s) => s.ticker)).toEqual(['TEVA']);
    const [batch] = await listImportBatches(db);
    expect(batch!.undoneAt).toBe('2026-12-03T10:00:00.000Z');
    await expect(undoImportBatch(env, batchId)).rejects.toThrow(/already undone/);
  });
});

describe('review fixes', () => {
  let db: DbClient;
  let env: ServiceEnv;
  beforeEach(async () => {
    db = await openMemoryDb();
    env = { db, clock: () => new Date('2026-12-03T10:00:00Z') };
  });
  const select = (plan: SecuritiesPlan) => new Set(plan.rows.filter((r) => r.defaultSelected).map((r) => r.index));
  const one = (line: string) => '﻿' + [HEADER, line].join('\n') + '\n';

  it('finding 2: an ILS file price is compared and stored × 100 for an existing ILA security', async () => {
    const id = await createSecurity(env, { name: 'Teva', ticker: 'TEVA', exchange: 'TASE', currency: 'ILA', securityType: 'STOCK', referenceNo: '629014' });
    await setManualPrice(env, id, 9450);
    const same = planSecurities(one('Teva,TEVA,629014,מניה,תל אביב,ILS,,94.5'), { existing: await loadSecurityRows(db) });
    expect(same.rows[0]).toMatchObject({ status: 'unchanged', price: 9450, changes: [] });
    expect(same.rows[0]!.corrections).toContainEqual({ kind: 'unit', from: 'ILS', to: 'ILA', source: 'rule' });

    const plan = planSecurities(one('Teva,TEVA,629014,מניה,תל אביב,ILS,,96.25'), { existing: await loadSecurityRows(db) });
    expect(plan.rows[0]).toMatchObject({ status: 'update', price: 9625, changes: ['price'], priceByDefault: true });
    await commitSecuritiesPlan(env, plan, { selected: select(plan), updateFields: new Set(DEFAULT_UPDATE_FIELDS) });
    expect((await loadSecurityRows(db))[0]).toMatchObject({ currency: 'ILA', currentPrice: 9625, priceSource: 'MANUAL' });
  });

  it('finding 7: the file price is not applied by default to an automatically priced security', async () => {
    const msft = await createSecurity(env, { name: 'Microsoft', ticker: 'MSFT', exchange: 'NASDAQ', currency: 'USD', securityType: 'STOCK' });
    const hand = await createSecurity(env, { name: 'Hand', ticker: 'HAND', exchange: 'NASDAQ', currency: 'USD', securityType: 'STOCK' });
    await setManualPrice(env, msft, 550);
    await setManualPrice(env, hand, 10);
    await db.exec("UPDATE securities SET price_source = 'AUTO' WHERE id = ?", [msft]);
    const text = '﻿' + [HEADER, 'Microsoft,MSFT,,מניה,NASDAQ,USD,,539', 'Hand,HAND,,מניה,NASDAQ,USD,,11'].join('\n') + '\n';
    const plan = planSecurities(text, { existing: await loadSecurityRows(db) });
    expect(plan.rows.map((r) => [r.status, r.changes, r.priceByDefault])).toEqual([
      ['update', ['price'], false],
      ['update', ['price'], true],
    ]);
    await commitSecuritiesPlan(env, plan, { selected: select(plan), updateFields: new Set(DEFAULT_UPDATE_FIELDS) });
    const price = async (id: number) => (await loadSecurityRows(db)).find((s) => s.id === id)!.currentPrice;
    expect(await price(msft)).toBe(550);
    expect(await price(hand)).toBe(11);

    // The owner ticks the auto-priced row's price explicitly.
    await commitSecuritiesPlan(env, plan, { selected: select(plan), updateFields: new Set(DEFAULT_UPDATE_FIELDS), priceRows: new Set([0]) });
    expect(await price(msft)).toBe(539);
  });
});
