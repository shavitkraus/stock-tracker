import { beforeEach, describe, expect, it } from 'vitest';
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
import { suggestLinks } from './mizrahi';

// Invented trades in Mizrahi's layout: a UTF-16 page named .xls.
const HEADER = [' תאריך פעולה', 'תאריך ערך', 'מספר נייר', 'שם נייר', 'תאריך סליקה', 'מטבע', 'קוד מטבע', 'סוג פעולה', 'כמות', 'שער פעולה', "עמלה/הוצ' סליקה", 'דמי שמירה', 'כספי-נטו', 'יתרה אחרי פעולה', 'עמלת קורספונדנט', '&nbsp;', ''];
const usd = (date: string, no: string, name: string, type: string, qty: string, price: string, fee: string, custody: string, net: string, held: string, corr: string) =>
  [` ${date}`, '&nbsp;', no, name, date, 'דולר ארה"ב', '001', type, ` ${qty}`, price, ` ${fee}`, custody, ` ${net}`, held, ` ${corr}`, ' ', ''];
const ils = (date: string, no: string, name: string, type: string, qty: string, price: string, fee: string, custody: string, net: string, held: string) =>
  [` ${date}`, '&nbsp;', no, name, date, 'שקל', '000', type, ` ${qty}`, price, ` ${fee}`, custody, ` ${net}`, held, '&nbsp;', ' ', ''];
const ROWS = [
  usd('10/03/25', '0070001', 'ACME ROCKET COR', 'מכירה', '-10.00', '120', '-25.00', '-0.50', '1,172.00', '&nbsp;', '-2.50'),
  usd('05/03/25', '0070001', 'ACME ROCKET COR', 'קניה', '10.00', '100', '-25.00', '&nbsp;', '-1,027.50', '10.00', '-2.50'),
  usd('06/03/25', '7000002', 'ACME TOOLS INC', 'קנית ניעז', '5.00', '20', '-25.00', '&nbsp;', '-127.50', '15.00', '-2.50'),
  ils('12/03/25', '7000003', '*קרן א', 'מכירה רצף', '-1,000.00', '150', '-45.00', '-1.00', '1,454.00', '500.00'),
];
function fileBytes(): ArrayBuffer {
  const tr = (cells: string[]) => `<tr>${cells.map((c) => `<td style='x'><b>${c}</b></td>`).join('')}</tr>`;
  const html = `<html><body><table>${tr(["תנועות בני''ע"])}${tr(['מספר חשבון:', '111-222333 ישראל ישראלי'])}</table><table>${[HEADER, ...ROWS].map(tr).join('')}</table></body></html>`;
  const out = new Uint8Array(2 + html.length * 2);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0xfeff, true);
  for (let i = 0; i < html.length; i++) view.setUint16(2 + i * 2, html.charCodeAt(i), true);
  return out.buffer;
}

describe('Mizrahi securities report', () => {
  let db: DbClient;
  let env: ServiceEnv;
  let account: { id: number; name: string };
  const ids: Record<string, number> = {};
  beforeEach(async () => {
    db = await openMemoryDb();
    env = { db, clock: () => new Date('2026-12-16T10:00:00Z') };
    account = { id: await createAccount(env, { name: 'Bank', color: '#3b82f6' }), name: 'Bank' };
    ids.ROCKET = await createSecurity(env, { name: 'Acme Rocket Corporation', ticker: 'ACR', exchange: 'NYSE', currency: 'USD', securityType: 'STOCK' });
    ids.TOOLS = await createSecurity(env, { name: 'Acme Tools', ticker: 'ACT', exchange: 'NYSE', currency: 'USD', securityType: 'STOCK' });
    ids.FUND = await createSecurity(env, { name: 'Fund A', ticker: 'FND.A', exchange: 'TASE', currency: 'ILS', securityType: 'FUND', referenceNo: '7000003' });
  });
  const context = async () => ({ account, securities: await loadSecurityRows(db), transactions: await loadTransactions(db) });
  const file = () => readBrokerFile(fileBytes(), 'report.xls');
  const links = async () => suggestLinks(await file(), await loadSecurityRows(db));
  const plan = async (choices: BrokerChoices = {}) => planBroker(await file(), await context(), { links: await links(), ...choices });

  it('reads the page, its account and what was held before it', async () => {
    const f = await file();
    expect(f).toMatchObject({ format: 'mizrahi', account: '111-222333', heldBefore: { '7000002': 10, '7000003': 1500 } });
    expect(accountOfFile(f, [{ id: 1, accountNumber: '222333' }, { id: 2, accountNumber: '111' }])?.id).toBe(1);
    expect(await links()).toEqual({ '70001': ids.ROCKET, '7000002': ids.TOOLS });
  });

  it('suggests nothing when two names fit equally', async () => {
    await createSecurity(env, { name: 'Acme Rocket Parts', ticker: 'ACP', exchange: 'NYSE', currency: 'USD', securityType: 'STOCK' });
    expect(await links()).toEqual({ '7000002': ids.TOOLS });
  });

  it('adds up the three fees and converts agorot; every row equals its net amount', async () => {
    const p = await plan({ beyond: { [ids.FUND!]: { kind: 'transfer', price: 1.2 } } });
    expect(p.counts).toMatchObject({ ready: 4, error: 0 });
    expect(p.rows.map((r) => r.txs[0])).toMatchObject([
      { tradeDate: '2025-03-05', type: 'BUY', securityId: ids.ROCKET, quantity: 10, price: 100, commission: 27.5 },
      { tradeDate: '2025-03-06', type: 'BUY', securityId: ids.TOOLS, quantity: 5, price: 20, commission: 27.5 },
      { tradeDate: '2025-03-10', type: 'SELL', quantity: 10, price: 120, commission: 28 },
      { tradeDate: '2025-03-12', type: 'SELL', securityId: ids.FUND, quantity: 1000, price: 1.5, commission: 46 },
    ]);
    expect(p.cashChange).toEqual({ ILS: 1454, USD: 17 });
  });

  it('by default an oversold security is short, and one only held gets an assumed purchase', async () => {
    const p = await plan({ defaults: { heldNote: 'held' } });
    expect(p.shortfalls).toMatchObject([{ securityId: ids.TOOLS, oversold: false, handling: 'transfer' }, { securityId: ids.FUND, oversold: true, handling: 'short' }]);
    expect(p.openings).toMatchObject([{ securityId: ids.TOOLS, tradeDate: '2000-01-01', quantity: 10, price: 18, notes: 'held' }]);
  });

  it('records what was held before the file once, and the holdings then equal the file', async () => {
    expect((await plan()).shortfalls).toMatchObject([
      { securityId: ids.TOOLS, shortfall: 10, heldBefore: true, salePrice: 20, handling: 'manual' },
      { securityId: ids.FUND, shortfall: 1500, heldBefore: true, salePrice: 1.5, handling: 'manual' },
    ]);
    const beyond: BrokerChoices['beyond'] = { [ids.TOOLS!]: { kind: 'transfer', price: 18 }, [ids.FUND!]: { kind: 'transfer', price: 1.35 } };
    expect(await commitBrokerPlan(env, await plan({ beyond }))).toMatchObject({ imported: 4, openings: 2, errors: 0 });
    const ctx = await context();
    const held = (id: number) => ctx.transactions.filter((t) => t.securityId === id).reduce((sum, t) => sum + (t.type === 'BUY' ? t.quantity! : -t.quantity!), 0);
    expect([held(ids.ROCKET!), held(ids.TOOLS!), held(ids.FUND!)]).toEqual([0, 15, 500]);
    expect(ctx.securities.find((s) => s.id === ids.TOOLS)!.referenceNo).toBe('7000002');

    const again = await plan();
    expect(again.counts).toMatchObject({ ready: 0, duplicate: 4, error: 0 });
    expect(again.shortfalls).toEqual([]);
    expect(compareBroker(await file(), ctx).lines.map((l) => l.status)).toEqual(Array(4).fill('match'));
  });
});
