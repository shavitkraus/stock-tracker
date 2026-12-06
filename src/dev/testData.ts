// Development only: fills an EMPTY database with test data, so the app can be tried in a fresh
// browser. Started by opening the dev server with `?seed=test` (see App.tsx); the import sits behind
// import.meta.env.DEV, so this file is not part of the production build. Goes through the normal
// services, so validation, audit and derived data are the same as for data entered by hand.
import type { ServiceEnv } from '../services/core';
import { createAccount } from '../services/accounts';
import { closeOption, createOption, loadStrategies, syncStrategyCatalog, type OptionDraft } from '../services/options';
import { createSecurity } from '../services/securities';
import { saveTransaction, type TxDraft } from '../services/transactions';

/** Returns false (and writes nothing) when the database already has an account. */
export async function seedTestData(env: ServiceEnv): Promise<boolean> {
  const [row] = await env.db.exec<{ n: number }>('SELECT count(*) AS n FROM accounts');
  if ((row?.n ?? 0) > 0) return false;

  await syncStrategyCatalog(env);
  const strategies = await loadStrategies(env.db);
  const strategy = (key: string) => strategies.find((s) => s.catalogKey === key)?.id ?? null;

  const a1 = await createAccount(env, { name: 'חשבון בדיקה 1', tradingPlatform: 'IBI', color: '#2563eb' });
  const a2 = await createAccount(env, { name: 'חשבון בדיקה 2', tradingPlatform: 'Interactive Brokers', color: '#16a34a' });

  const aapl = await createSecurity(env, { name: 'Apple Inc.', ticker: 'AAPL', exchange: 'NASDAQ', currency: 'USD', securityType: 'STOCK' }, { manualPrice: 238.5 });
  const msft = await createSecurity(env, { name: 'Microsoft Corp.', ticker: 'MSFT', exchange: 'NASDAQ', currency: 'USD', securityType: 'STOCK' }, { manualPrice: 447.2 });
  const lumi = await createSecurity(env, { name: 'בנק לאומי', ticker: 'LUMI', exchange: 'TASE', currency: 'ILA', securityType: 'STOCK' }, { manualPrice: 4680 });
  const teva = await createSecurity(env, { name: 'טבע', ticker: 'TEVA', exchange: 'TASE', currency: 'ILA', securityType: 'STOCK' }, { manualPrice: 6450 });

  // Every date is different. TASE prices are in agorot.
  const txs: TxDraft[] = [
    { accountId: a1, tradeDate: '2026-06-01', type: 'DEPOSIT', currency: 'ILS', amount: 10000 },
    { accountId: a1, tradeDate: '2026-06-02', type: 'DEPOSIT', currency: 'USD', amount: 10000 },
    { accountId: a2, tradeDate: '2026-06-03', type: 'DEPOSIT', currency: 'ILS', amount: 10000 },
    { accountId: a2, tradeDate: '2026-06-04', type: 'DEPOSIT', currency: 'USD', amount: 10000 },
    { accountId: a1, tradeDate: '2026-06-10', type: 'BUY', securityId: aapl, quantity: 15, price: 225, currency: 'USD', commission: 1 },
    { accountId: a1, tradeDate: '2026-06-24', type: 'BUY', securityId: msft, quantity: 8, price: 430, currency: 'USD', commission: 1 },
    { accountId: a1, tradeDate: '2026-07-08', type: 'BUY', securityId: lumi, quantity: 100, price: 4500, currency: 'ILS', commission: 5 },
    { accountId: a1, tradeDate: '2026-08-05', type: 'BUY', securityId: teva, quantity: 50, price: 6500, currency: 'ILS', commission: 5 },
    { accountId: a1, tradeDate: '2026-10-01', type: 'SELL', securityId: aapl, quantity: 5, price: 240, currency: 'USD', commission: 1 },
    { accountId: a2, tradeDate: '2026-06-17', type: 'BUY', securityId: msft, quantity: 10, price: 440, currency: 'USD', commission: 1 },
    { accountId: a2, tradeDate: '2026-07-01', type: 'BUY', securityId: aapl, quantity: 20, price: 232, currency: 'USD', commission: 1 },
    { accountId: a2, tradeDate: '2026-07-15', type: 'BUY', securityId: teva, quantity: 80, price: 6200, currency: 'ILS', commission: 5 },
    { accountId: a2, tradeDate: '2026-09-09', type: 'SELL', securityId: msft, quantity: 4, price: 455, currency: 'USD', commission: 1 },
    { accountId: a2, tradeDate: '2026-10-28', type: 'SELL', securityId: teva, quantity: 80, price: 6600, currency: 'ILS', commission: 5 },
  ];
  for (const tx of txs) await saveTransaction(env, tx);

  const opt = (
    accountId: number,
    underlyingSecurityId: number,
    optionType: 'CALL' | 'PUT',
    side: 'BUY' | 'SELL',
    strike: number,
    expiryDate: string,
    openDate: string,
    openPrice: number,
    strategyKey: string,
    delta: number,
    iv: number,
    extra: Partial<OptionDraft> = {},
  ): OptionDraft => ({
    accountId, underlyingSecurityId, optionType, side, strike, expiryDate, openDate, openPrice,
    quantity: 1, openCommission: 1.5, strategyId: strategy(strategyKey), delta, iv, ...extra,
  });

  // Past expiries are expired on save; a close before such an expiry goes in the draft itself.
  const options: { draft: OptionDraft; close?: { date: string; price: number; commission: number } }[] = [
    { draft: opt(a1, aapl, 'CALL', 'SELL', 250, '2026-12-18', '2026-11-03', 3.2, 'covered-call', 0.28, 24, { notes: 'נגד 100 מניות AAPL' }) },
    { draft: opt(a1, msft, 'PUT', 'BUY', 420, '2027-01-15', '2026-10-14', 9.5, 'long-put', -0.31, 27) },
    { draft: opt(a1, aapl, 'PUT', 'SELL', 210, '2026-10-16', '2026-09-08', 2.4, 'cash-secured-put', -0.18, 29) },
    { draft: opt(a1, msft, 'CALL', 'BUY', 460, '2026-11-20', '2026-08-19', 12, 'long-call', 0.42, 26, { closeDate: '2026-10-07', closePrice: 18.5, closeCommission: 1.5 }) },
    { draft: opt(a1, aapl, 'CALL', 'BUY', 240, '2027-03-19', '2026-11-25', 8.1, 'long-call', 0.52, 25) },
    { draft: opt(a2, msft, 'CALL', 'BUY', 440, '2027-01-15', '2026-10-21', 15, 'bull-call-spread', 0.55, 26, { notes: 'רגל קנייה' }) },
    { draft: opt(a2, msft, 'CALL', 'SELL', 470, '2027-01-15', '2026-10-22', 5.5, 'bull-call-spread', 0.3, 25, { notes: 'רגל מכירה' }) },
    { draft: opt(a2, msft, 'CALL', 'SELL', 480, '2026-11-20', '2026-09-15', 4, 'short-call', 0.2, 24) },
    { draft: opt(a2, aapl, 'PUT', 'BUY', 220, '2026-12-18', '2026-07-22', 6.8, 'long-put', -0.35, 30), close: { date: '2026-09-30', price: 3.1, commission: 1.5 } },
    { draft: opt(a2, aapl, 'PUT', 'SELL', 215, '2027-02-19', '2026-11-12', 4.4, 'short-put', -0.22, 27) },
  ];
  for (const o of options) {
    const id = await createOption(env, o.draft);
    if (o.close) await closeOption(env, id, o.close);
  }
  return true;
}
