// Service and repository tests against in-memory SQLite (same schema and migrations as the app).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DbClient } from '../db/client';
import { LATEST_SCHEMA_VERSION } from '../db/migrate';
import { openMemoryDb } from '../db/testing/memoryDb';
import { accountDeleteImpact, createAccount, deleteAccount } from './accounts';
import { ValidationError, type ServiceEnv } from './core';
import { getEffectiveRate, recordRate, setManualRate } from './fx';
import type { QuotesFile } from './github';
import { loadOptions } from '../db/repositories/read';
import {
  closeOption,
  createOption,
  createStrategy,
  deleteStrategy,
  dismissStrategyLinkNotice,
  expireOptions,
  planCatalogSync,
  strategyLinkNotice,
  isCatalogStrategy,
  loadStrategies,
  OPTION_LAST_COMMISSION,
  optionIssues,
  setOptionLastPrice,
  setStrategiesVisible,
  setStrategyVisible,
  syncStrategyCatalog,
  updateOption,
  updateStrategy,
  updateStrategyNotes,
} from './options';
import { STRATEGY_CATALOG } from '../domain/strategyCatalog';
import { applyQuotes, createSecurity, deleteSecurity, SecurityInUseError, setManualPrice } from './securities';
import { getSetting } from './settings';
import {
  accountUpdate,
  deleteTransaction,
  executeOrder,
  HoldingIntegrityError,
  saveTransaction,
  type TxDraft,
} from './transactions';

let db: DbClient;
let env: ServiceEnv;
let clock = new Date('2026-11-15T10:00:00Z');

beforeEach(async () => {
  db = await openMemoryDb();
  clock = new Date('2026-11-15T10:00:00Z');
  env = { db, clock: () => clock };
});

const one = async (sql: string, params: (string | number | null)[] = []) => (await db.exec(sql, params))[0]!;
const cash = async (accountId: number) => {
  const rows = await db.exec('SELECT currency, balance FROM cash_cache WHERE account_id = ?', [accountId]);
  return Object.fromEntries(rows.map((r) => [r.currency, r.balance]));
};
const holding = async (accountId: number, securityId: number) =>
  (await db.exec('SELECT quantity, avg_cost FROM holdings_cache WHERE account_id = ? AND security_id = ?', [accountId, securityId]))[0];

async function setup() {
  const acc = await createAccount(env, { name: 'Main' });
  const usd = await createSecurity(env, { name: 'Nvidia', ticker: 'NVDA', exchange: 'NASDAQ', currency: 'USD', securityType: 'STOCK' });
  return { acc, usd };
}
const buy = (accountId: number, securityId: number, quantity: number, price: number, extra: Partial<TxDraft> = {}): TxDraft => ({
  accountId,
  securityId,
  tradeDate: '2026-11-01',
  type: 'BUY',
  quantity,
  price,
  ...extra,
});
const sell = (accountId: number, securityId: number, quantity: number, price: number, extra: Partial<TxDraft> = {}): TxDraft => ({
  ...buy(accountId, securityId, quantity, price, { tradeDate: '2026-11-10', ...extra }),
  type: 'SELL',
});

describe('schema', () => {
  it('migrates to the latest version with every table and view', async () => {
    expect((await db.info()).userVersion).toBe(LATEST_SCHEMA_VERSION);
    const names = (await db.exec("SELECT name FROM sqlite_schema WHERE type IN ('table','view') ORDER BY name")).map((r) => r.name);
    for (const n of [
      'accounts', 'securities', 'transactions', 'watchlist', 'tasks', 'fx_rates', 'settings', 'import_batches',
      'saved_queries', 'audit_log', 'holdings_cache', 'cash_cache', 'options', 'option_strategies',
      'v_transactions', 'v_holdings', 'v_cash', 'v_open_orders', 'v_open_tasks', 'v_options',
    ]) expect(names).toContain(n);
  });

  it('rolls a failed transaction back completely', async () => {
    const { acc } = await setup();
    await expect(
      db.transaction(async (tx) => {
        await tx.exec("INSERT INTO settings (key, value, updated_at) VALUES ('x', '1', 'now')");
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await db.exec("SELECT * FROM settings WHERE key = 'x'")).toHaveLength(0);
    expect(acc).toBeGreaterThan(0);
  });
});

describe('transactions', () => {
  it('rounds, derives currency and gross amount, and fills the caches', async () => {
    const { acc, usd } = await setup();
    await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-01', type: 'DEPOSIT', currency: 'USD', amount: 1000 });
    await saveTransaction(env, buy(acc, usd, 3, 100.1234567, { commission: 2 }));
    const tx = await one("SELECT * FROM transactions WHERE type = 'BUY'");
    expect([tx.currency, tx.price, tx.amount]).toEqual(['USD', 100.123457, 300.37]);
    expect(await cash(acc)).toEqual({ ILS: 0, USD: 697.63 });
    expect(await holding(acc, usd)).toEqual({ quantity: 3, avg_cost: 100.123457 });
    expect(await getSetting(db, 'tx.lastCommission')).toBe(2);
  });

  it('reports every validation problem next to its field', async () => {
    const { acc, usd } = await setup();
    const err = await saveTransaction(env, { accountId: acc, tradeDate: '2026-02-30', type: 'BUY', securityId: usd, quantity: -1 }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).issues.map((i) => i.path).sort()).toEqual(['tradeDate']);
    const err2 = await saveTransaction(env, { accountId: acc, tradeDate: '2026-02-01', type: 'BUY', securityId: usd, quantity: -1, price: 0 }).catch((e) => e);
    expect((err2 as ValidationError).issues.map((i) => i.path).sort()).toEqual(['price', 'quantity']);
  });

  it('§20.7 rejects overselling and deleting a BUY that a later SELL needs', async () => {
    const { acc, usd } = await setup();
    const b = await saveTransaction(env, buy(acc, usd, 10, 5));
    await expect(saveTransaction(env, sell(acc, usd, 11, 6))).rejects.toBeInstanceOf(HoldingIntegrityError);
    await saveTransaction(env, sell(acc, usd, 10, 6));
    await expect(deleteTransaction(env, b.id)).rejects.toBeInstanceOf(HoldingIntegrityError);
    // A sale dated before the purchase is refused too.
    await expect(saveTransaction(env, sell(acc, usd, 1, 6, { tradeDate: '2026-10-01' }))).rejects.toBeInstanceOf(HoldingIntegrityError);
    // "force" (Data area repair) saves anyway.
    await deleteTransaction(env, b.id, { origin: 'DATA_AREA', force: true });
    expect(await holding(acc, usd)).toBeUndefined();
  });

  it('§20.8 edits a SELL of the full position', async () => {
    const { acc, usd } = await setup();
    await saveTransaction(env, buy(acc, usd, 10, 5));
    const s = await saveTransaction(env, sell(acc, usd, 10, 6));
    await saveTransaction(env, sell(acc, usd, 10, 7.5, { tradeDate: '2026-11-12' }), s.id);
    const row = await one('SELECT price, trade_date, amount FROM transactions WHERE id = ?', [s.id]);
    expect(row).toEqual({ price: 7.5, trade_date: '2026-11-12', amount: 75 });
    expect((await cash(acc)).USD).toBe(25);
  });

  it('§20.12 account update', async () => {
    const { acc } = await setup();
    await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-01', type: 'DEPOSIT', currency: 'ILS', amount: 150 });
    await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-01', type: 'DEPOSIT', currency: 'USD', amount: 20 });
    await accountUpdate(env, acc, { date: '2026-11-15', time: '12:00', cashIls: 1000, cashUsd: 0 });
    await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-16', type: 'DEPOSIT', currency: 'USD', amount: 50 });
    expect(await cash(acc)).toEqual({ ILS: 1000, USD: 50 });
  });

  it('§20.13 deleting an account removes its transactions and tasks; securities remain', async () => {
    const { acc, usd } = await setup();
    await saveTransaction(env, buy(acc, usd, 1, 5));
    await db.exec("INSERT INTO tasks (security_id, account_id, due_date, description, created_at, updated_at) VALUES (?, ?, '2026-12-01', 't', 'x', 'x')", [usd, acc]);
    expect(await accountDeleteImpact(env, acc)).toEqual({ transactions: 1, tasks: 1, options: 0 });
    await deleteAccount(env, acc);
    expect(await db.exec('SELECT * FROM transactions')).toHaveLength(0);
    expect(await db.exec('SELECT * FROM tasks')).toHaveLength(0);
    expect(await db.exec('SELECT * FROM cash_cache')).toHaveLength(0);
    expect(await db.exec('SELECT * FROM securities')).toHaveLength(1);
  });

  it('warns about negative cash but saves', async () => {
    const { acc, usd } = await setup();
    const r = await saveTransaction(env, buy(acc, usd, 2, 10));
    expect(r.negativeCash).toEqual({ USD: -20 });
  });

  it('converts currency with the amount actually received', async () => {
    const { acc } = await setup();
    await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-01', type: 'DEPOSIT', currency: 'ILS', amount: 9000 });
    await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-02', type: 'FX_CONVERSION', fxFromCurrency: 'ILS', fxFromAmount: 9000, fxToAmount: 2477 });
    const row = await one("SELECT fx_to_currency, fx_rate_ils_per_usd FROM transactions WHERE type = 'FX_CONVERSION'");
    expect(row).toEqual({ fx_to_currency: 'USD', fx_rate_ils_per_usd: 3.633428 });
    expect(await cash(acc)).toEqual({ ILS: 0, USD: 2477 });
  });

  it('§20.12 an account update leaves holdings alone', async () => {
    const { acc, usd } = await setup();
    await saveTransaction(env, buy(acc, usd, 10, 5));
    await accountUpdate(env, acc, { date: '2026-11-15', time: '12:00', cashIls: 0, cashUsd: 100 });
    expect(await holding(acc, usd)).toEqual({ quantity: 10, avg_cost: 5 });
    expect(await cash(acc)).toEqual({ ILS: 0, USD: 100 });
  });

  it('an edit keeps fields the form does not show (review #1)', async () => {
    const { acc, usd } = await setup();
    const opening = await saveTransaction(env, buy(acc, usd, 10, 5, { isOpening: true, sourceHash: 'h1' }));
    await saveTransaction(env, buy(acc, usd, 10, 5, { notes: 'edited' }), opening.id);
    expect(await one('SELECT is_opening, source_hash, notes FROM transactions WHERE id = ?', [opening.id])).toEqual({
      is_opening: 1,
      source_hash: 'h1',
      notes: 'edited',
    });
    expect((await cash(acc)).USD).toBe(0);

    const o = await saveTransaction(env, { accountId: acc, securityId: usd, tradeDate: '2026-11-02', type: 'STOP_LOSS', quantity: 10, price: 4, orderExpiryDate: '2026-12-15' });
    await executeOrder(env, o.id, { date: '2026-11-20' });
    await saveTransaction(env, { accountId: acc, securityId: usd, tradeDate: '2026-11-02', type: 'STOP_LOSS', quantity: 10, price: 4, orderExpiryDate: '2026-12-15', notes: 'x' }, o.id);
    expect((await one('SELECT order_status FROM transactions WHERE id = ?', [o.id])).order_status).toBe('EXECUTED');
  });

  it('edits a SELL into another security and checks both positions', async () => {
    const { acc, usd } = await setup();
    const other = await createSecurity(env, { name: 'Apple', ticker: 'AAPL', exchange: 'NASDAQ', currency: 'USD', securityType: 'STOCK' });
    await saveTransaction(env, buy(acc, usd, 10, 5));
    await saveTransaction(env, buy(acc, other, 3, 5));
    const s = await saveTransaction(env, sell(acc, usd, 4, 6));
    await expect(saveTransaction(env, sell(acc, other, 4, 6), s.id)).rejects.toBeInstanceOf(HoldingIntegrityError);
    await saveTransaction(env, sell(acc, other, 3, 6), s.id);
    expect([(await holding(acc, usd))!.quantity, await holding(acc, other)]).toEqual([10, undefined]);
  });

  it('refuses fees on cash actions', async () => {
    const { acc } = await setup();
    await expect(
      saveTransaction(env, { accountId: acc, tradeDate: '2026-11-01', type: 'FEE', currency: 'USD', amount: 5, commission: 1 }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('keeps a typed rate when the to-amount is the one it produces', async () => {
    const { acc } = await setup();
    await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-02', type: 'FX_CONVERSION', fxFromCurrency: 'ILS', fxFromAmount: 197, fxRateIlsPerUsd: 3.64, fxToAmount: 54.12 });
    expect(await one("SELECT fx_to_amount, fx_rate_ils_per_usd FROM transactions WHERE type = 'FX_CONVERSION'")).toEqual({
      fx_to_amount: 54.12,
      fx_rate_ils_per_usd: 3.64,
    });
  });

  it('cache purchase cost matches the engine on large positions (review #3)', async () => {
    const { acc, usd } = await setup();
    await saveTransaction(env, buy(acc, usd, 100000, 5));
    await saveTransaction(env, buy(acc, usd, 50000, 6, { tradeDate: '2026-11-02' }));
    expect((await one('SELECT purchase_cost FROM v_holdings')).purchase_cost).toBe(800000);
  });

  it('writes an audit entry for every change', async () => {
    const { acc } = await setup();
    const r = await saveTransaction(env, { accountId: acc, tradeDate: '2026-11-01', type: 'DEPOSIT', currency: 'USD', amount: 5 });
    await deleteTransaction(env, r.id);
    const log = await db.exec("SELECT action, origin FROM audit_log WHERE table_name = 'transactions' ORDER BY id");
    expect(log).toEqual([
      { action: 'INSERT', origin: 'APP' },
      { action: 'DELETE', origin: 'APP' },
    ]);
  });
});

describe('orders', () => {
  const stop = (accountId: number, securityId: number, quantity: number, price: number, expiry = '2026-12-15'): TxDraft => ({
    accountId,
    securityId,
    tradeDate: '2026-11-02',
    type: 'STOP_LOSS',
    quantity,
    price,
    orderExpiryDate: expiry,
  });

  it('§20.10 an order changes nothing until executed; execution sells on the chosen date', async () => {
    const { acc, usd } = await setup();
    await saveTransaction(env, buy(acc, usd, 10, 5));
    const before = await cash(acc);
    const o = await saveTransaction(env, stop(acc, usd, 10, 4));
    expect(await cash(acc)).toEqual(before);
    expect((await holding(acc, usd))!.quantity).toBe(10);

    const r = await executeOrder(env, o.id, { date: '2026-11-20' });
    const sale = await one('SELECT type, trade_date, price, quantity, origin_order_id FROM transactions WHERE id = ?', [r.id]);
    expect(sale).toEqual({ type: 'SELL', trade_date: '2026-11-20', price: 4, quantity: 10, origin_order_id: o.id });
    expect((await one('SELECT order_status FROM transactions WHERE id = ?', [o.id])).order_status).toBe('EXECUTED');
    expect((await cash(acc)).USD).toBe(-10);
    expect(await db.exec('SELECT * FROM v_open_orders')).toHaveLength(0);
  });

  it('refuses an order for more than is held', async () => {
    const { acc, usd } = await setup();
    const b = await saveTransaction(env, buy(acc, usd, 10, 5));
    await expect(saveTransaction(env, stop(acc, usd, 11, 4))).rejects.toBeInstanceOf(ValidationError);
    // Turning the only BUY into an order leaves nothing held (review #6).
    await expect(saveTransaction(env, stop(acc, usd, 10, 4), b.id)).rejects.toBeInstanceOf(ValidationError);
  });

  it('§20.22 executing one order that closes the position cancels the others', async () => {
    const { acc, usd } = await setup();
    await saveTransaction(env, buy(acc, usd, 10, 5));
    const o1 = await saveTransaction(env, stop(acc, usd, 10, 4));
    const o2 = await saveTransaction(env, stop(acc, usd, 6, 3));
    const r = await executeOrder(env, o1.id, { date: '2026-11-20' });
    expect(r.cancelledOrderIds).toEqual([o2.id]);
    expect(await db.exec('SELECT * FROM v_open_orders')).toHaveLength(0);
  });

  it('§20.11 a sale that closes the position cancels that account\'s orders only; tasks stay open', async () => {
    const { acc, usd } = await setup();
    const other = await createAccount(env, { name: 'Other' });
    await saveTransaction(env, buy(acc, usd, 10, 5));
    await saveTransaction(env, buy(other, usd, 10, 5));
    const o1 = await saveTransaction(env, stop(acc, usd, 10, 4));
    const o2 = await saveTransaction(env, stop(acc, usd, 5, 3));
    const o3 = await saveTransaction(env, stop(other, usd, 10, 4));
    await db.exec(
      "INSERT INTO tasks (security_id, account_id, due_date, description, created_at, updated_at) VALUES (?, ?, '2026-12-01', 'a', 'x', 'x'), (?, ?, '2026-12-01', 'b', 'x', 'x'), (?, NULL, '2026-12-01', 'c', 'x', 'x')",
      [usd, acc, usd, other, usd],
    );
    const r = await saveTransaction(env, sell(acc, usd, 10, 6));
    expect(r.cancelledOrderIds.sort()).toEqual([o1.id, o2.id].sort());
    expect((await one('SELECT order_status FROM transactions WHERE id = ?', [o3.id])).order_status).toBe('ACTIVE');
    expect((await db.exec("SELECT description FROM tasks WHERE status = 'OPEN' ORDER BY description")).map((t) => t.description)).toEqual(['a', 'b', 'c']);
  });

  it('§20.22 buy with stop loss; partial sales reduce the order, the last one cancels it', async () => {
    const { acc, usd } = await setup();
    // No expiry given: one month after the buy date (§20.24).
    const b = await saveTransaction(env, buy(acc, usd, 55, 180), null, {
      withStopLoss: { price: 173, isManual: false },
    });
    const order = await one('SELECT quantity, price, order_status, order_expiry_date FROM transactions WHERE id = ?', [b.createdOrderId]);
    expect(order).toEqual({ quantity: 55, price: 173, order_status: 'ACTIVE', order_expiry_date: '2026-12-01' });

    const s1 = await saveTransaction(env, sell(acc, usd, 20, 185));
    expect(s1.reducedOrders).toEqual([{ orderId: b.createdOrderId, from: 55, to: 35 }]);
    const s2 = await saveTransaction(env, sell(acc, usd, 35, 185, { tradeDate: '2026-11-11' }));
    expect(s2.cancelledOrderIds).toEqual([b.createdOrderId]);
    expect(await db.exec('SELECT * FROM v_open_orders')).toHaveLength(0);
  });

  it('changing an order\'s type to SELL executes it', async () => {
    const { acc, usd } = await setup();
    await saveTransaction(env, buy(acc, usd, 10, 5));
    const o = await saveTransaction(env, stop(acc, usd, 10, 4));
    const r = await saveTransaction(env, sell(acc, usd, 10, 4, { tradeDate: '2026-11-21' }), o.id);
    expect(r.executedOrderId).toBe(o.id);
    expect((await one('SELECT origin_order_id FROM transactions WHERE id = ?', [r.id])).origin_order_id).toBe(o.id);
  });

  it('trailing stop computes its trigger and ratchets on a price rise', async () => {
    const { acc, usd } = await setup();
    await saveTransaction(env, buy(acc, usd, 10, 500));
    const o = await saveTransaction(env, {
      accountId: acc, tradeDate: '2026-11-02', type: 'TRAILING_STOP_LOSS', securityId: usd, quantity: 10,
      orderExpiryDate: '2026-12-15', tslRefPrice: 600, tslStepType: 'PERCENT', tslStepValue: 8,
    });
    expect((await one('SELECT price FROM transactions WHERE id = ?', [o.id])).price).toBe(552);
    await setManualPrice(env, usd, 650);
    expect(await one('SELECT tsl_ref_price, price FROM transactions WHERE id = ?', [o.id])).toEqual({ tsl_ref_price: 650, price: 598 });
    await setManualPrice(env, usd, 620);
    expect((await one('SELECT tsl_ref_price FROM transactions WHERE id = ?', [o.id])).tsl_ref_price).toBe(650);
  });

  describe('Buy with Stop Loss: link and edit', () => {
    const stops = () => db.exec("SELECT id, quantity, price, order_status, order_expiry_date, source_buy_id FROM transactions WHERE type = 'STOP_LOSS' ORDER BY id");

    it('links the order to its BUY; editing the BUY updates that order instead of adding one', async () => {
      const { acc, usd } = await setup();
      const b = await saveTransaction(env, buy(acc, usd, 10, 50), null, { withStopLoss: { price: 45, isManual: false } });
      expect((await one('SELECT source_buy_id FROM transactions WHERE id = ?', [b.createdOrderId])).source_buy_id).toBe(b.id);

      const e = await saveTransaction(env, buy(acc, usd, 12, 50), b.id, { withStopLoss: { price: 44, expiryDate: '2026-12-20', isManual: true } });
      expect(e.createdOrderId).toBeNull();
      expect(e.updatedOrderId).toBe(b.createdOrderId);
      expect(await stops()).toEqual([
        { id: b.createdOrderId, quantity: 12, price: 44, order_status: 'ACTIVE', order_expiry_date: '2026-12-20', source_buy_id: b.id },
      ]);
      expect((await one('SELECT order_is_manual FROM transactions WHERE id = ?', [b.createdOrderId])).order_is_manual).toBe(1);
      // Omitted (e.g. the Data area): the order is left alone.
      await saveTransaction(env, buy(acc, usd, 12, 51), b.id);
      expect(await stops()).toHaveLength(1);
      expect((await one('SELECT order_status FROM transactions WHERE id = ?', [b.createdOrderId])).order_status).toBe('ACTIVE');
    });

    it('legacy data: the single active unlinked STOP_LOSS of the account and security is updated and linked', async () => {
      const { acc, usd } = await setup();
      const b = await saveTransaction(env, buy(acc, usd, 10, 50));
      const legacy = await saveTransaction(env, stop(acc, usd, 10, 45));
      const e = await saveTransaction(env, buy(acc, usd, 10, 50), b.id, { withStopLoss: { price: 46, isManual: false } });
      expect(e.updatedOrderId).toBe(legacy.id);
      expect(e.createdOrderId).toBeNull();
      expect(await stops()).toEqual([
        { id: legacy.id, quantity: 10, price: 46, order_status: 'ACTIVE', order_expiry_date: '2026-12-15', source_buy_id: b.id },
      ]);
    });

    it('legacy data with two active orders: no guess, a new linked order is created', async () => {
      const { acc, usd } = await setup();
      const b = await saveTransaction(env, buy(acc, usd, 10, 50));
      await saveTransaction(env, stop(acc, usd, 5, 45));
      await saveTransaction(env, stop(acc, usd, 5, 44));
      const e = await saveTransaction(env, buy(acc, usd, 10, 50), b.id, { withStopLoss: { price: 46, isManual: false } });
      expect(e.createdOrderId).not.toBeNull();
      expect((await stops()).map((s) => [s.price, s.source_buy_id])).toEqual([[45, null], [44, null], [46, b.id]]);
    });

    it('clearing the Stop Loss on an edited BUY cancels its active order', async () => {
      const { acc, usd } = await setup();
      const b = await saveTransaction(env, buy(acc, usd, 10, 50), null, { withStopLoss: { price: 45, isManual: false } });
      const e = await saveTransaction(env, buy(acc, usd, 10, 50), b.id, { withStopLoss: null });
      expect(e.cancelledOrderIds).toEqual([b.createdOrderId]);
      expect((await stops()).map((s) => s.order_status)).toEqual(['CANCELLED']);
      // A new BUY without a Stop Loss touches no order.
      const other = await saveTransaction(env, stop(acc, usd, 10, 40));
      await saveTransaction(env, buy(acc, usd, 1, 50), null, { withStopLoss: null });
      expect((await one('SELECT order_status FROM transactions WHERE id = ?', [other.id])).order_status).toBe('ACTIVE');
    });

    it('never touches an executed order: editing the BUY creates a new one', async () => {
      const { acc, usd } = await setup();
      const b = await saveTransaction(env, buy(acc, usd, 20, 50), null, { withStopLoss: { price: 45, isManual: false } });
      const orderId = b.createdOrderId!;
      // Partially executed: reduce the order to 10, then execute it.
      await saveTransaction(env, { ...stop(acc, usd, 10, 45), orderExpiryDate: '2026-12-01' }, orderId);
      await executeOrder(env, orderId, { date: '2026-11-05' });
      const before = await one('SELECT * FROM transactions WHERE id = ?', [orderId]);
      expect(before.order_status).toBe('EXECUTED');
      expect(before.source_buy_id).toBe(b.id);

      const e = await saveTransaction(env, buy(acc, usd, 20, 50), b.id, { withStopLoss: { price: 47, isManual: false } });
      expect(e.updatedOrderId).toBeNull();
      expect(e.createdOrderId).not.toBeNull();
      expect(await one('SELECT * FROM transactions WHERE id = ?', [orderId])).toEqual(before);
      // The new order covers the BUY quantity, reduced to what is still held (10).
      expect((await one('SELECT quantity, order_status, source_buy_id FROM transactions WHERE id = ?', [e.createdOrderId]))).toEqual({
        quantity: 10,
        order_status: 'ACTIVE',
        source_buy_id: b.id,
      });
      // Clearing the Stop Loss then cancels only the active one.
      await saveTransaction(env, buy(acc, usd, 20, 50), b.id, { withStopLoss: null });
      expect((await one('SELECT order_status FROM transactions WHERE id = ?', [orderId])).order_status).toBe('EXECUTED');
      expect((await one('SELECT order_status FROM transactions WHERE id = ?', [e.createdOrderId])).order_status).toBe('CANCELLED');
    });
  });
});

describe('securities and quotes', () => {
  it('derives quote symbols and refuses deleting a security in use', async () => {
    const { acc, usd } = await setup();
    const teva = await createSecurity(env, { name: 'Teva', ticker: 'TEVA', exchange: 'TASE', currency: 'ILS', securityType: 'STOCK' });
    const fund = await createSecurity(env, { name: 'Fund', ticker: 'KSM.F77', exchange: 'TASE', currency: 'ILS', securityType: 'FUND', quoteSymbol: null });
    const rows = await db.exec('SELECT id, quote_symbol FROM securities ORDER BY id');
    expect(rows.map((r) => r.quote_symbol)).toEqual(['NVDA', 'TEVA.TA', null]);
    await saveTransaction(env, buy(acc, usd, 1, 5));
    await expect(deleteSecurity(env, usd)).rejects.toBeInstanceOf(SecurityInUseError);
    await deleteSecurity(env, teva);
    expect(fund).toBeGreaterThan(0);
  });

  it('rejects a currency that does not fit the exchange', async () => {
    await expect(createSecurity(env, { name: 'X', ticker: 'X', exchange: 'NYSE', currency: 'ILS', securityType: 'STOCK' })).rejects.toBeInstanceOf(ValidationError);
  });

  it('§20.16 a failed quote keeps the price and its time; a good one updates both', async () => {
    const { usd } = await setup();
    const teva = await createSecurity(env, { name: 'Teva', ticker: 'TEVA', exchange: 'TASE', currency: 'ILS', securityType: 'STOCK' });
    const file = (nvda: QuotesFile['quotes'][string]): QuotesFile => ({
      schemaVersion: 1,
      generatedAt: '2026-11-15T07:17:42Z',
      fx: { pair: 'USD/ILS', rate: 3.199, rateDate: '2026-11-13', source: 'BOI', status: 'OK' },
      quotes: { NVDA: nvda, 'TEVA.TA': { status: 'OK', price: 14030, currency: 'ILA' } },
    });
    expect(await applyQuotes(env, file({ status: 'OK', price: 162.85, currency: 'USD' }))).toEqual({ updated: 2, failed: 0, missing: 0 });
    const ok = await one('SELECT current_price, price_updated_at, price_status, price_source FROM securities WHERE id = ?', [usd]);
    expect(ok).toEqual({ current_price: 162.85, price_updated_at: '2026-11-15T10:00:00.000Z', price_status: 'OK', price_source: 'AUTO' });
    expect((await one('SELECT current_price FROM securities WHERE id = ?', [teva])).current_price).toBe(140.3);

    clock = new Date('2026-11-15T11:00:00Z');
    await applyQuotes(env, file({ status: 'NOT_FOUND', error: 'No data found' }));
    const failed = await one('SELECT current_price, price_updated_at, price_status, price_error FROM securities WHERE id = ?', [usd]);
    expect(failed).toEqual({ current_price: 162.85, price_updated_at: '2026-11-15T10:00:00.000Z', price_status: 'FAILED', price_error: 'No data found' });

    await setManualPrice(env, usd, 170);
    const manual = await one('SELECT price_updated_at, price_status, price_source FROM securities WHERE id = ?', [usd]);
    expect(manual).toEqual({ price_updated_at: '2026-11-15T11:00:00.000Z', price_status: 'OK', price_source: 'MANUAL' });
    expect((await getEffectiveRate(env))?.rate.toNumber()).toBe(3.199);
  });

  it('a one-row "Update now" applies only that security\'s quote', async () => {
    const { usd } = await setup();
    const teva = await createSecurity(env, { name: 'Teva', ticker: 'TEVA', exchange: 'TASE', currency: 'ILS', securityType: 'STOCK' });
    await setManualPrice(env, usd, 150);
    const before = await one('SELECT current_price, price_updated_at, price_source FROM securities WHERE id = ?', [usd]);
    clock = new Date('2026-11-15T12:00:00Z');
    const file: QuotesFile = {
      schemaVersion: 1,
      generatedAt: '2026-11-15T12:00:00Z',
      fx: { pair: 'USD/ILS', rate: 3.199, rateDate: '2026-11-13', source: 'BOI', status: 'OK' },
      quotes: { NVDA: { status: 'OK', price: 162.85, currency: 'USD' }, 'TEVA.TA': { status: 'OK', price: 14030, currency: 'ILA' } },
      partial: ['TEVA.TA'],
    };
    expect(await applyQuotes(env, file, { only: ['TEVA.TA'] })).toEqual({ updated: 1, failed: 0, missing: 0 });
    expect(await one('SELECT current_price, price_updated_at, price_source FROM securities WHERE id = ?', [usd])).toEqual(before);
    expect(await one('SELECT current_price, price_updated_at, price_source FROM securities WHERE id = ?', [teva])).toEqual({
      current_price: 140.3,
      price_updated_at: '2026-11-15T12:00:00.000Z',
      price_source: 'AUTO',
    });
  });

  it('v_holdings reports value and P/L in money', async () => {
    const { acc, usd } = await setup();
    await saveTransaction(env, buy(acc, usd, 10, 5));
    await setManualPrice(env, usd, 12);
    expect(await one('SELECT market_value, purchase_cost, profit_loss, profit_loss_pct FROM v_holdings')).toEqual({
      market_value: 120,
      purchase_cost: 50,
      profit_loss: 70,
      profit_loss_pct: 140,
    });
  });
});

describe('FX override', () => {
  it('is used until a newer automatic rate arrives, then cleared', async () => {
    await db.transaction((tx) => recordRate(tx, { rate: 3.64, rateDate: '2026-11-13', source: 'BOI', fetchedAt: '2026-11-15T07:00:00Z' }));
    await setManualRate(env, 3.7);
    expect(await getEffectiveRate(env)).toMatchObject({ isManual: true });
    await db.transaction((tx) => recordRate(tx, { rate: 3.65, rateDate: '2026-11-16', source: 'BOI', fetchedAt: '2026-11-16T07:00:00Z' }));
    expect((await getEffectiveRate(env))?.rate.toNumber()).toBe(3.65);
    expect(await getSetting(db, 'fx.manualOverride')).toBeUndefined();
  });
});

describe('options', () => {
  it('stores a sale with negative quantity, moves cash, closes and expires', async () => {
    const { acc, usd } = await setup();
    const base = {
      accountId: acc, underlyingSecurityId: usd, optionType: 'PUT' as const, expiryDate: '2026-11-20',
      strike: 150, delta: -0.3, iv: 45, openDate: '2026-11-01', openPrice: 1,
    };
    const sold = await createOption(env, { ...base, side: 'SELL', quantity: 1 });
    expect((await one('SELECT quantity FROM options WHERE id = ?', [sold])).quantity).toBe(-1);
    expect((await cash(acc)).USD).toBe(100);

    await closeOption(env, sold, { date: '2026-11-10', price: 1.2 });
    expect((await cash(acc)).USD).toBe(-20);
    expect((await one('SELECT realised_pl FROM v_options WHERE id = ?', [sold])).realised_pl).toBe(-20);

    const bought = await createOption(env, { ...base, side: 'BUY', quantity: 2, openPrice: 0.5 });
    expect(await expireOptions(env, '2026-11-21')).toEqual([bought]);
    expect(await one('SELECT close_price, close_date, close_reason FROM options WHERE id = ?', [bought])).toEqual({
      close_price: 0,
      close_date: '2026-11-20',
      close_reason: 'EXPIRED',
    });
    expect((await cash(acc)).USD).toBe(-120);
  });

  const optionBase = (accountId: number, underlyingSecurityId: number) => ({
    accountId, underlyingSecurityId, optionType: 'CALL' as const, side: 'BUY' as const, expiryDate: '2026-12-18',
    strike: 76, delta: 0.4, iv: 30, quantity: 1, openDate: '2026-11-01', openPrice: 2,
  });

  it('manual last price: the old one becomes the previous price, audited; refused once closed', async () => {
    const { acc, usd } = await setup();
    const id = await createOption(env, { ...optionBase(acc, usd), quantity: 2, openPrice: 2 });
    const prices = () => one('SELECT last_price, prev_price, last_price_at FROM options WHERE id = ?', [id]);
    expect(await prices()).toEqual({ last_price: null, prev_price: null, last_price_at: null });

    await setOptionLastPrice(env, id, 2.5);
    expect(await prices()).toEqual({ last_price: 2.5, prev_price: null, last_price_at: '2026-11-15T10:00:00.000Z' });
    clock = new Date('2026-11-16T10:00:00Z');
    await setOptionLastPrice(env, id, 3);
    expect(await prices()).toEqual({ last_price: 3, prev_price: 2.5, last_price_at: '2026-11-16T10:00:00.000Z' });
    expect(await one('SELECT market_value, unrealised_pl, daily_pl FROM v_options WHERE id = ?', [id])).toEqual({
      market_value: 600,
      unrealised_pl: 200,
      daily_pl: 100,
    });
    const audits = await db.exec("SELECT after_json FROM audit_log WHERE table_name = 'options' AND row_id = ? AND action = 'UPDATE'", [id]);
    expect(audits).toHaveLength(2);

    // The same price again changes nothing; cash is never affected.
    await setOptionLastPrice(env, id, 3);
    expect((await prices()).prev_price).toBe(2.5);
    expect((await cash(acc)).USD).toBe(-400);

    // Editing the option keeps the prices unless the draft names one.
    await updateOption(env, id, { ...optionBase(acc, usd), quantity: 2, openPrice: 2, notes: 'x' });
    expect((await prices()).last_price).toBe(3);
    await updateOption(env, id, { ...optionBase(acc, usd), quantity: 2, openPrice: 2, lastPrice: 3.5 });
    expect(await prices()).toMatchObject({ last_price: 3.5, prev_price: 3 });

    await expect(setOptionLastPrice(env, id, -1)).rejects.toBeInstanceOf(ValidationError);
    await closeOption(env, id, { date: '2026-11-16', price: 3 });
    await expect(setOptionLastPrice(env, id, 4)).rejects.toBeInstanceOf(ValidationError);
    expect((await one('SELECT unrealised_pl FROM v_options WHERE id = ?', [id])).unrealised_pl).toBeNull();
  });

  it('keeps notes and remembers the last option commission', async () => {
    const { acc, usd } = await setup();
    const id = await createOption(env, { ...optionBase(acc, usd), notes: ' wheel ', openCommission: 1.25 });
    expect((await loadOptions(db)).find((o) => o.id === id)?.notes).toBe('wheel');
    expect(await getSetting(db, OPTION_LAST_COMMISSION)).toBe(1.25);
    await closeOption(env, id, { date: '2026-11-05', price: 3, commission: 0.75 });
    expect(await getSetting(db, OPTION_LAST_COMMISSION)).toBe(0.75);
  });

  it('reports validation issues with stable codes', async () => {
    const { acc, usd } = await setup();
    const err = await createOption(env, { ...optionBase(acc, usd), strike: 0, quantity: 0, openPrice: -1, expiryDate: '2026-13-01' }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(Object.fromEntries((err as ValidationError).issues.map((i) => [i.path, i.code]))).toEqual({
      strike: 'positive',
      quantity: 'not_zero',
      openPrice: 'not_negative',
      expiryDate: 'invalid_date',
    });
    expect(optionIssues({ ...optionBase(acc, usd), closePrice: 1 })).toEqual([
      expect.objectContaining({ path: 'closeDate', code: 'required' }),
    ]);
  });

  // The clock says 2026-11-15 (also in Israel).
  const status = async (id: number) =>
    one('SELECT close_price, close_date, close_reason, close_commission FROM options WHERE id = ?', [id]);

  it('expires at once an option saved with its expiry already past (create and edit)', async () => {
    const { acc, usd } = await setup();
    const id = await createOption(env, { ...optionBase(acc, usd), expiryDate: '2026-11-10', openCommission: 1 });
    expect(await status(id)).toEqual({ close_price: 0, close_date: '2026-11-10', close_reason: 'EXPIRED', close_commission: 0 });
    // Bought at 2: the whole premium is the loss.
    expect((await cash(acc)).USD).toBe(-201);

    const live = await createOption(env, optionBase(acc, usd));
    expect((await status(live)).close_reason).toBeNull();
    await updateOption(env, live, { ...optionBase(acc, usd), expiryDate: '2026-11-14' });
    expect(await status(live)).toMatchObject({ close_reason: 'EXPIRED', close_date: '2026-11-14' });
    // The expiry day itself is still live.
    const today = await createOption(env, { ...optionBase(acc, usd), expiryDate: '2026-11-15', openDate: '2026-11-15' });
    expect((await status(today)).close_reason).toBeNull();
  });

  it('expires at the open date when stored data has the expiry before it', async () => {
    const { acc, usd } = await setup();
    const id = await createOption(env, optionBase(acc, usd));
    await db.exec("UPDATE options SET expiry_date = '2026-10-20' WHERE id = ?", [id]);
    expect(await expireOptions(env, '2026-11-15')).toEqual([id]);
    expect((await status(id)).close_date).toBe('2026-11-01');
  });

  it('checks the expiry and close dates against the open and expiry dates', async () => {
    const { acc, usd } = await setup();
    const codes = async (p: Promise<unknown>) => Object.fromEntries(((await p.catch((e) => e)) as ValidationError).issues.map((i) => [i.path, i.code]));
    expect(await codes(createOption(env, { ...optionBase(acc, usd), expiryDate: '2026-10-31' }))).toEqual({ expiryDate: 'before_open' });
    expect(optionIssues({ ...optionBase(acc, usd), closeDate: '2026-12-19', closePrice: 1 })).toEqual([
      expect.objectContaining({ path: 'closeDate', code: 'after_expiry' }),
    ]);
    expect(optionIssues({ ...optionBase(acc, usd), closeDate: '2026-12-18', closePrice: 1 })).toEqual([]);

    const id = await createOption(env, { ...optionBase(acc, usd), expiryDate: '2026-11-20' });
    expect(await codes(closeOption(env, id, { date: '2026-11-21', price: 1 }))).toEqual({ closeDate: 'after_expiry' });
    expect(await codes(closeOption(env, id, { date: '2026-10-31', price: 1 }))).toEqual({ closeDate: 'before_open' });
    expect(await codes(closeOption(env, id, { date: '2026-11-20', price: 1, commission: -1 }))).toEqual({ closeCommission: 'not_negative' });
    await closeOption(env, id, { date: '2026-11-20', price: 1 });
    expect((await status(id)).close_reason).toBe('CLOSED');
  });

  it('accepts only a whole number of contracts', async () => {
    const { acc, usd } = await setup();
    for (const quantity of [1.5, 0.0000001, -0.4]) {
      const err = (await createOption(env, { ...optionBase(acc, usd), quantity }).catch((e) => e)) as ValidationError;
      expect(err.issues.map((i) => [i.path, i.code])).toEqual([['quantity', 'whole_contracts']]);
    }
    const sold = await createOption(env, { ...optionBase(acc, usd), side: 'SELL', quantity: -3 });
    expect((await one('SELECT quantity FROM options WHERE id = ?', [sold])).quantity).toBe(-3);
  });

  it('refuses to reopen an option that expired while its form was open', async () => {
    const { acc, usd } = await setup();
    const id = await createOption(env, { ...optionBase(acc, usd), expiryDate: '2026-11-20' });
    clock = new Date('2026-11-22T10:00:00Z');
    await expireOptions(env, '2026-11-22');
    const err = (await updateOption(env, id, { ...optionBase(acc, usd), expiryDate: '2026-11-20', notes: 'stale' }).catch((e) => e)) as ValidationError;
    expect(err.issues).toEqual([expect.objectContaining({ path: '', code: 'stale_closed' })]);
    expect((await status(id)).close_reason).toBe('EXPIRED');
  });

  it('keeps EXPIRED when the close price of an expired option is edited, and recomputes cash and P/L', async () => {
    const { acc, usd } = await setup();
    const id = await createOption(env, { ...optionBase(acc, usd), expiryDate: '2026-11-10' });
    expect((await cash(acc)).USD).toBe(-200);
    await updateOption(env, id, { ...optionBase(acc, usd), expiryDate: '2026-11-10', closeDate: '2026-11-10', closePrice: 0.5, closeCommission: 1 });
    expect(await status(id)).toEqual({ close_price: 0.5, close_date: '2026-11-10', close_reason: 'EXPIRED', close_commission: 1 });
    expect((await cash(acc)).USD).toBe(-151);
    expect((await one('SELECT realised_pl FROM v_options WHERE id = ?', [id])).realised_pl).toBe(-151);
  });

  it('does not let an import overwrite the last option commission', async () => {
    const { acc, usd } = await setup();
    await createOption(env, { ...optionBase(acc, usd), openCommission: 2 });
    await createOption(env, { ...optionBase(acc, usd), openCommission: 9 }, 'IMPORT');
    expect(await getSetting(db, OPTION_LAST_COMMISSION)).toBe(2);
  });

  it('expires nothing when nothing is due', async () => {
    const { acc, usd } = await setup();
    await createOption(env, optionBase(acc, usd));
    expect(await expireOptions(env, '2026-12-18')).toEqual([]);
    expect(await expireOptions(env, '2026-12-18')).toEqual([]);
  });

  it('deletes a strategy: linked options stay, lose the link, and the audit log records it', async () => {
    const { acc, usd } = await setup();
    const wheel = await createStrategy(env, { name: 'Wheel', notes: 'puts then calls' });
    await createStrategy(env, { name: 'Another' });
    const a = await createOption(env, { ...optionBase(acc, usd), strategyId: wheel });
    const b = await createOption(env, { ...optionBase(acc, usd), strategyId: wheel });
    expect((await loadStrategies(db)).map((s) => s.name)).toEqual(['Another', 'Wheel']);
    expect(await createStrategy(env, { name: 'Wheel' }).catch((e) => (e as ValidationError).issues[0]?.code)).toBe('duplicate');
    // Uniqueness ignores case, on create and on rename.
    expect(await createStrategy(env, { name: 'wHEEL' }).catch((e) => (e as ValidationError).issues[0]?.code)).toBe('duplicate');
    const another = (await loadStrategies(db)).find((s) => s.name === 'Another')!.id;
    expect(await updateStrategy(env, another, { name: 'WHEEL' }).catch((e) => (e as ValidationError).issues[0]?.code)).toBe('duplicate');
    await updateStrategy(env, wheel, { name: 'WHEEL', notes: null });
    await updateStrategy(env, wheel, { name: 'Wheel', notes: 'puts then calls' });

    expect(await deleteStrategy(env, wheel)).toBe(2);
    expect((await loadOptions(db)).filter((o) => o.id === a || o.id === b).map((o) => o.strategyId)).toEqual([null, null]);
    const audit = await db.exec("SELECT table_name, row_id, action FROM audit_log WHERE (table_name = 'options' AND action = 'UPDATE') OR (table_name = 'option_strategies' AND action = 'DELETE') ORDER BY id");
    expect(audit).toEqual([
      { table_name: 'options', row_id: a, action: 'UPDATE' },
      { table_name: 'options', row_id: b, action: 'UPDATE' },
      { table_name: 'option_strategies', row_id: wheel, action: 'DELETE' },
    ]);
    expect((await loadStrategies(db)).map((s) => s.name)).toEqual(['Another']);
  });
});

describe('strategy catalogue', () => {
  const first = STRATEGY_CATALOG[0]!;
  const optionBase = (accountId: number, underlyingSecurityId: number) => ({
    accountId, underlyingSecurityId, optionType: 'CALL' as const, side: 'BUY' as const, expiryDate: '2026-12-18',
    strike: 76, delta: 0.4, iv: 30, quantity: 1, openDate: '2026-11-01', openPrice: 2,
  });
  const auditCount = async () => Number((await one('SELECT COUNT(*) AS n FROM audit_log')).n);

  it('inserts one visible row per catalogue entry, audited, and is idempotent with no write the second time', async () => {
    expect(await syncStrategyCatalog(env)).toEqual({ changed: STRATEGY_CATALOG.length, linked: [], skipped: [] });
    const rows = await loadStrategies(db);
    expect(rows).toHaveLength(STRATEGY_CATALOG.length);
    expect(await strategyLinkNotice(db)).toEqual([]);
    for (const c of STRATEGY_CATALOG) {
      expect(rows.find((r) => r.catalogKey === c.key)).toMatchObject({ name: c.name, visible: true, notes: null });
    }
    const audited = await auditCount();
    expect(audited).toBe(STRATEGY_CATALOG.length);
    const changesBefore = Number((await one('SELECT total_changes() AS n')).n);
    expect((await syncStrategyCatalog(env)).changed).toBe(0);
    expect(await auditCount()).toBe(audited);
    expect(Number((await one('SELECT total_changes() AS n')).n)).toBe(changesBefore);
  });

  it('attaches the key to an existing row with the same name (any case) and keeps its name, notes and options', async () => {
    const { acc, usd } = await setup();
    const mine = await createStrategy(env, { name: first.name.toUpperCase(), notes: 'my notes' });
    const opt = await createOption(env, { ...optionBase(acc, usd), strategyId: mine });
    expect(await syncStrategyCatalog(env)).toEqual({ changed: STRATEGY_CATALOG.length, linked: [first.name.toUpperCase()], skipped: [] });
    const rows = await loadStrategies(db);
    expect(rows).toHaveLength(STRATEGY_CATALOG.length);
    // The notice lists the linked name until dismissed.
    expect(await strategyLinkNotice(db)).toEqual([first.name.toUpperCase()]);
    await dismissStrategyLinkNotice(env);
    expect(await strategyLinkNotice(db)).toEqual([]);
    expect(rows.find((r) => r.id === mine)).toMatchObject({ name: first.name.toUpperCase(), notes: 'my notes', catalogKey: first.key, visible: true });
    expect((await loadOptions(db)).find((o) => o.id === opt)?.strategyId).toBe(mine);
    expect(await one("SELECT action FROM audit_log WHERE table_name = 'option_strategies' AND row_id = ? ORDER BY id DESC LIMIT 1", [mine])).toEqual({ action: 'UPDATE' });
  });

  it('only adds entries that are missing, e.g. new ones in a later version', async () => {
    expect((await syncStrategyCatalog(env, [{ key: 'k-one', name: 'One' }])).changed).toBe(1);
    expect((await syncStrategyCatalog(env, [{ key: 'k-one', name: 'One renamed' }, { key: 'k-two', name: 'Two' }])).changed).toBe(1);
    expect((await loadStrategies(db)).map((s) => [s.name, s.catalogKey])).toEqual([
      ['One', 'k-one'],
      ['Two', 'k-two'],
    ]);
  });

  it('re-links a row whose key left the catalogue, by name', async () => {
    await syncStrategyCatalog(env, [{ key: 'old-key', name: 'Spread' }]);
    const id = (await loadStrategies(db))[0]!.id;
    expect(await syncStrategyCatalog(env, [{ key: 'new-key', name: 'spread' }])).toEqual({ changed: 1, linked: ['Spread'], skipped: [] });
    expect((await loadStrategies(db)).map((s) => [s.id, s.name, s.catalogKey])).toEqual([[id, 'Spread', 'new-key']]);
  });

  it('skips an entry whose name belongs to another catalogue row, warns, and opens no write for it', async () => {
    await syncStrategyCatalog(env, [{ key: 'a', name: 'Same' }]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const catalog = [{ key: 'a', name: 'Same' }, { key: 'b', name: 'SAME' }];
    const changesBefore = Number((await one('SELECT total_changes() AS n')).n);
    expect(await planCatalogSync(db, catalog)).toEqual([{ kind: 'skip', key: 'b', name: 'SAME' }]);
    expect(await syncStrategyCatalog(env, catalog)).toEqual({ changed: 0, linked: [], skipped: ['b'] });
    expect(Number((await one('SELECT total_changes() AS n')).n)).toBe(changesBefore);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('says when a new name belongs to a built-in strategy, even a hidden one', async () => {
    await syncStrategyCatalog(env);
    const cat = (await loadStrategies(db)).find((s) => s.catalogKey === first.key)!;
    await setStrategyVisible(env, cat.id, false);
    const issue = await createStrategy(env, { name: first.name.toLowerCase() }).catch((e) => (e as ValidationError).issues[0]);
    expect(issue).toMatchObject({ path: 'name', code: 'duplicate_builtin', params: { id: cat.id } });
    const mine = await createStrategy(env, { name: 'Mine' });
    expect(await updateStrategy(env, mine, { name: first.name }).catch((e) => (e as ValidationError).issues[0]?.code)).toBe('duplicate_builtin');
    await createStrategy(env, { name: 'Other' });
    expect(await createStrategy(env, { name: 'other' }).catch((e) => (e as ValidationError).issues[0]?.code)).toBe('duplicate');
  });

  it('shows and hides strategies; only changed rows are written', async () => {
    await syncStrategyCatalog(env);
    const custom = await createStrategy(env, { name: 'My own' });
    const cat = (await loadStrategies(db)).find((s) => s.catalogKey === first.key)!.id;
    await setStrategyVisible(env, cat, false);
    expect((await loadStrategies(db)).find((s) => s.id === cat)?.visible).toBe(false);
    const before = await auditCount();
    expect(await setStrategiesVisible(env, [cat, custom], false)).toBe(1);
    expect(await auditCount()).toBe(before + 1);
    expect((await loadStrategies(db)).filter((s) => !s.visible).map((s) => s.id).sort()).toEqual([cat, custom].sort());
    expect(await setStrategiesVisible(env, [cat, custom], true)).toBe(2);
    // Sync never shows a hidden row again.
    await setStrategyVisible(env, cat, false);
    expect((await syncStrategyCatalog(env)).changed).toBe(0);
    expect((await loadStrategies(db)).find((s) => s.id === cat)?.visible).toBe(false);
    await expect(setStrategyVisible(env, 9999, true)).rejects.toThrow('not found');
  });

  it('stores direction, explanation and legs of an own strategy, and updates them', async () => {
    const legs = [
      { side: 'BUY' as const, type: 'CALL' as const, quantity: 2, note: ' far strike ' },
      { side: 'SELL' as const, type: 'PUT' as const, quantity: 1 },
    ];
    const id = await createStrategy(env, { name: 'Risk reversal 2:1', direction: 'BULLISH', summary: ' up ', notes: 'on red days', legs });
    const get = async () => (await loadStrategies(db)).find((s) => s.id === id)!;
    expect(await get()).toMatchObject({
      direction: 'BULLISH',
      summary: 'up',
      notes: 'on red days',
      legs: [
        { side: 'BUY', type: 'CALL', quantity: 2, note: 'far strike' },
        { side: 'SELL', type: 'PUT', quantity: 1, note: null },
      ],
    });
    // Details left out of the draft stay; the notes editor leaves them alone too.
    await updateStrategy(env, id, { name: 'Renamed', notes: 'x' });
    await updateStrategyNotes(env, id, 'y');
    expect(await get()).toMatchObject({ name: 'Renamed', notes: 'y', direction: 'BULLISH', summary: 'up' });
    expect((await get()).legs).toHaveLength(2);
    await updateStrategy(env, id, { name: 'Renamed', direction: 'BEARISH', summary: '', legs: [] });
    expect(await get()).toMatchObject({ direction: 'BEARISH', summary: null, legs: [] });
    for (const quantity of [0, -1, 1.5]) {
      await expect(updateStrategy(env, id, { name: 'Renamed', legs: [{ side: 'BUY', type: 'CALL', quantity }] })).rejects.toBeInstanceOf(ValidationError);
    }
    // Valid JSON of another shape (SQL console) reads as no legs.
    await db.exec("UPDATE option_strategies SET legs = '[1]' WHERE id = ?", [id]);
    expect((await get()).legs).toEqual([]);
    // A built-in strategy has no details of its own.
    await syncStrategyCatalog(env);
    const cat = (await loadStrategies(db)).find((s) => s.catalogKey === first.key)!;
    expect(await updateStrategy(env, cat.id, { name: cat.name, direction: 'BEARISH' }).catch((e) => (e as ValidationError).issues[0]?.code)).toBe('catalog_details');
  });

  it('refuses to delete or rename a catalogue strategy, but edits its notes; custom ones keep rename and delete', async () => {
    await syncStrategyCatalog(env);
    const cat = (await loadStrategies(db)).find((s) => s.catalogKey === first.key)!;
    const code = (e: unknown) => (e as ValidationError).issues[0]?.code;
    expect(await deleteStrategy(env, cat.id).catch(code)).toBe('catalog_delete');
    expect(await updateStrategy(env, cat.id, { name: `${cat.name} x` }).catch(code)).toBe('catalog_rename');
    await updateStrategy(env, cat.id, { name: cat.name, notes: 'note A' });
    expect((await loadStrategies(db)).find((s) => s.id === cat.id)?.notes).toBe('note A');
    await updateStrategyNotes(env, cat.id, '  note B  ');
    expect((await loadStrategies(db)).find((s) => s.id === cat.id)).toMatchObject({ name: cat.name, notes: 'note B' });
    await updateStrategyNotes(env, cat.id, '   ');
    expect((await loadStrategies(db)).find((s) => s.id === cat.id)?.notes).toBeNull();
    expect(isCatalogStrategy(cat)).toBe(true);

    const custom = await createStrategy(env, { name: 'Mine' });
    await updateStrategy(env, custom, { name: 'Mine 2' });
    expect(await deleteStrategy(env, custom)).toBe(0);
    // A key no longer in the catalogue counts as custom.
    expect(isCatalogStrategy({ catalogKey: 'no-such-key' })).toBe(false);
    expect(isCatalogStrategy({ catalogKey: null })).toBe(false);
  });
});
