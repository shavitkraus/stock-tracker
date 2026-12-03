// Service and repository tests against in-memory SQLite (same schema and migrations as the app).
import { beforeEach, describe, expect, it } from 'vitest';
import type { DbClient } from '../db/client';
import { LATEST_SCHEMA_VERSION } from '../db/migrate';
import { openMemoryDb } from '../db/testing/memoryDb';
import { accountDeleteImpact, createAccount, deleteAccount } from './accounts';
import { ValidationError, type ServiceEnv } from './core';
import { getEffectiveRate, recordRate, setManualRate } from './fx';
import type { QuotesFile } from './github';
import { closeOption, createOption, expireOptions } from './options';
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

  it('§20.11 Sell from the portfolio cancels that account\'s orders and tasks only', async () => {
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
    const r = await saveTransaction(env, sell(acc, usd, 10, 6), null, { cancelTasksOnClose: true });
    expect(r.cancelledOrderIds.sort()).toEqual([o1.id, o2.id].sort());
    expect(r.cancelledTaskIds).toHaveLength(1);
    expect((await one('SELECT order_status FROM transactions WHERE id = ?', [o3.id])).order_status).toBe('ACTIVE');
    expect((await db.exec("SELECT description FROM tasks WHERE status = 'OPEN' ORDER BY description")).map((t) => t.description)).toEqual(['b', 'c']);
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
});
