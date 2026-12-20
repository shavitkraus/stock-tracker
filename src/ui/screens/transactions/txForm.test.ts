import { beforeEach, describe, expect, it } from 'vitest';
import { computeHoldings } from '../../../domain/holdings';
import { dec } from '../../../domain/money';
import type { TxRecord } from '../../../db/repositories/rows';
import { mkTx, resetIds } from '../../../test/helpers';
import {
  availableQuantity,
  buildDraft,
  effectNotes,
  formStateFromTx,
  FORM_TYPES,
  fxFactor,
  fxRecalcFromRate,
  fxRecalcFromTo,
  heldOptions,
  newFormState,
  nextEntryState,
  parsePrefill,
  tradeTotal,
  trailingTriggerOf,
  visibleFields,
  withTradeDate,
  withTradePrefill,
  type BuildContext,
  type TxFormState,
} from './txForm';

const units: Record<number, 'USD' | 'ILS' | 'ILA'> = { 1: 'USD', 2: 'ILA', 3: 'ILS' };
const ctx: BuildContext = { unitOf: (id) => units[id] };

const base = (p: Partial<TxFormState> = {}): TxFormState => ({
  ...newFormState({ today: '2026-12-03', now: '10:15', accountId: 7, commission: 5, rate: 3.6 }),
  ...p,
});

beforeEach(() => resetIds());

describe('newFormState / nextEntryState', () => {
  it('defaults: today, now, BUY, last commission, one-month expiries, current rate', () => {
    const s = base();
    expect(s).toMatchObject({
      tradeDate: '2026-12-03',
      tradeTime: '10:15',
      type: 'BUY',
      commission: '5',
      otherFee: '0',
      currency: 'USD',
      orderExpiryDate: '2027-01-03',
      slExpiryDate: '2027-01-03',
      fxRateIlsPerUsd: '3.6',
      orderStatus: 'ACTIVE',
    });
  });

  it('Add keeps account and type, resets the rest', () => {
    const prev = base({ type: 'SELL', securityId: 1, quantity: '3', price: '10', notes: 'x' });
    const s = nextEntryState(prev, { today: '2026-12-04', now: '09:00', commission: 7 });
    expect(s).toMatchObject({ accountId: 7, type: 'SELL', securityId: null, quantity: '', price: '', notes: '', tradeDate: '2026-12-04', commission: '7' });
  });

  it('untouched expiry dates follow the trade date', () => {
    const s = withTradeDate(base(), '2026-01-31', false, true);
    expect(s.orderExpiryDate).toBe('2026-02-28');
    expect(s.slExpiryDate).toBe('2027-01-03');
    expect(withTradeDate(base(), '2026-0', false, false).orderExpiryDate).toBe('2027-01-03');
  });

  it('offers every type except Account Update', () => {
    expect(FORM_TYPES).not.toContain('ACCOUNT_RESET');
    expect(FORM_TYPES).toHaveLength(10);
  });
});

describe('visibleFields', () => {
  it('per type', () => {
    expect(visibleFields('DEPOSIT')).toMatchObject({ security: false, amount: true, currency: 'select', fees: false, total: false });
    expect(visibleFields('DIVIDEND')).toMatchObject({ security: true, securityOptional: true, quantity: false, amount: true });
    expect(visibleFields('BUY')).toMatchObject({ security: true, quantity: true, price: true, currency: 'derived', fees: true, total: true, stopLossOnBuy: true });
    expect(visibleFields('SELL').stopLossOnBuy).toBe(false);
    expect(visibleFields('STOP_LOSS')).toMatchObject({ order: true, price: true, trailing: false, fees: false });
    expect(visibleFields('TRAILING_STOP_LOSS')).toMatchObject({ order: true, price: false, trailing: true });
    expect(visibleFields('FX_CONVERSION')).toMatchObject({ fx: true, currency: 'none', security: false });
    expect(visibleFields('ACCOUNT_RESET')).toMatchObject({ reset: true, security: false, amount: false });
  });
});

describe('tradeTotal', () => {
  it('BUY adds fees, SELL subtracts them, ILA price is in agorot', () => {
    expect(tradeTotal('BUY', '3', '100.1', 'USD', '2', '0.5')!.toString()).toBe('302.8');
    expect(tradeTotal('SELL', '3', '100.1', 'USD', '2', '0.5')!.toString()).toBe('297.8');
    expect(tradeTotal('BUY', '10', '1234', 'ILA', '0', '0')!.toString()).toBe('123.4');
    // exact decimals, not floats
    expect(tradeTotal('BUY', '3', '0.1', 'USD', '0', '0')!.toString()).toBe('0.3');
  });
  it('incomplete input → null; empty price counts as 0 (custom securities)', () => {
    expect(tradeTotal('BUY', '', '10', 'USD', '0', '0')).toBeNull();
    expect(tradeTotal('BUY', '2', 'abc', 'USD', '0', '0')).toBeNull();
    expect(tradeTotal('BUY', '2', '', 'USD', '1', '0')!.toString()).toBe('1');
  });
});

describe('trailing trigger and FX', () => {
  it('600 with 8 % → 552; amount step', () => {
    expect(trailingTriggerOf({ tslRefPrice: '600', tslStepType: 'PERCENT', tslStepValue: '8' })!.toString()).toBe('552');
    expect(trailingTriggerOf({ tslRefPrice: '600', tslStepType: 'AMOUNT', tslStepValue: '25' })!.toString()).toBe('575');
    expect(trailingTriggerOf({ tslRefPrice: '', tslStepType: 'AMOUNT', tslStepValue: '25' })).toBeNull();
  });

  it('rate typed → to-amount; to-amount typed → rate', () => {
    const s = { fxFromCurrency: 'ILS' as const, fxFromAmount: '9000', fxRateIlsPerUsd: '3.6', fxToAmount: '' };
    expect(fxRecalcFromRate(s).fxToAmount).toBe('2500');
    expect(fxRecalcFromTo({ ...s, fxToAmount: '2477' }).fxRateIlsPerUsd).toBe('3.633428');
    const usd = { fxFromCurrency: 'USD' as const, fxFromAmount: '100', fxRateIlsPerUsd: '3.2', fxToAmount: '' };
    expect(fxRecalcFromRate(usd).fxToAmount).toBe('320');
    expect(fxFactor(usd)!.toString()).toBe('3.2');
    expect(fxFactor({ ...usd, fxFromCurrency: 'ILS' })!.toString()).toBe('0.3125');
    // incomplete: unchanged
    expect(fxRecalcFromRate({ ...s, fxRateIlsPerUsd: '' })).toEqual({ ...s, fxRateIlsPerUsd: '' });
  });
});

describe('held securities and available quantity', () => {
  it('an edited SELL adds its own quantity back; its security stays offered after closing', () => {
    const buy = mkTx({ type: 'BUY', accountId: 7, securityId: 1, quantity: 10, price: 5 });
    const sell = mkTx({ type: 'SELL', accountId: 7, securityId: 1, quantity: 10, price: 6, tradeDate: '2026-02-01' });
    const other = mkTx({ type: 'BUY', accountId: 7, securityId: 2, quantity: 4, price: 100 });
    const txs = [buy, sell, other];
    const holdings = [...computeHoldings(txs).values()];
    expect(availableQuantity(txs, 7, 1).toString()).toBe('0');
    expect(availableQuantity(txs, 7, 1, sell.id).toString()).toBe('10');

    const forNew = heldOptions(txs, holdings, 7, null);
    expect([...forNew.keys()]).toEqual([2]);
    expect(forNew.get(2)!.avgCost!.toString()).toBe('100');

    const forEdit = heldOptions(txs, holdings, 7, sell);
    expect(forEdit.get(1)).toMatchObject({ avgCost: null });
    expect(forEdit.get(1)!.available.toString()).toBe('10');
    expect(heldOptions(txs, holdings, null, null).size).toBe(0);
    expect(heldOptions(txs, holdings, 8, sell).size).toBe(0);
  });
});

describe('buildDraft', () => {
  it('BUY: trade fields only, currency from the security, with Stop Loss option', () => {
    const r = buildDraft(base({ securityId: 2, quantity: '10', price: '1,234', commission: '3', slPrice: '1100', slIsManual: true }), ctx);
    expect(r.errors).toEqual({});
    expect(r.draft).toEqual({
      accountId: 7,
      tradeDate: '2026-12-03',
      tradeTime: '10:15',
      type: 'BUY',
      notes: null,
      securityId: 2,
      quantity: 10,
      price: 1234,
      currency: 'ILS',
      commission: 3,
      otherFee: 0,
      isOpening: false,
    });
    expect(r.options.withStopLoss).toEqual({ price: 1100, expiryDate: '2027-01-03', isManual: true });
  });

  it('BUY: invalid stop-loss price is a field error', () => {
    expect(buildDraft(base({ securityId: 1, quantity: '1', price: '1', slPrice: '-2' }), ctx).errors).toEqual({ slPrice: { code: 'positive' } });
    expect(buildDraft(base({ securityId: 1, quantity: '1', price: '1', slPrice: 'x' }), ctx).draft).toBeNull();
  });

  it('cash type: amount from the expression, fees not sent', () => {
    const r = buildDraft(base({ type: 'DEPOSIT', currency: 'ILS', amount: '18+100', tradeTime: '' }), ctx);
    expect(r.draft).toEqual({ accountId: 7, tradeDate: '2026-12-03', tradeTime: null, type: 'DEPOSIT', notes: null, currency: 'ILS', amount: 118 });
    const bad = buildDraft(base({ type: 'DEPOSIT', amount: '18+' }), ctx);
    expect(bad.draft).toBeNull();
    expect(bad.errors.amount).toEqual({ code: 'expression', params: { position: 4 } });
    // empty amount → null, the service reports "required"
    expect(buildDraft(base({ type: 'WITHDRAWAL', amount: '' }), ctx).draft!.amount).toBeNull();
  });

  it('DIVIDEND: optional security', () => {
    const r = buildDraft(base({ type: 'DIVIDEND', amount: '12.5', securityId: null }), ctx);
    expect(r.draft).toMatchObject({ type: 'DIVIDEND', securityId: null, amount: 12.5, currency: 'USD' });
    expect(r.draft).not.toHaveProperty('quantity');
  });

  it('SELL: quantity above available is refused locally', () => {
    const s = base({ type: 'SELL', securityId: 1, quantity: '11', price: '6' });
    const r = buildDraft(s, { ...ctx, available: dec(10) });
    expect(r.errors.quantity).toEqual({ code: 'exceeds_holding', params: { available: 10 } });
    const ok = buildDraft({ ...s, quantity: '10' }, { ...ctx, available: dec(10) });
    expect(ok.draft).toMatchObject({ type: 'SELL', quantity: 10, price: 6, currency: 'USD' });
    expect(ok.options).toEqual({});
  });

  it('STOP_LOSS: order fields; inactive orders are not checked against holdings', () => {
    const s = base({ type: 'STOP_LOSS', securityId: 1, quantity: '5', price: '90', orderIsManual: true });
    expect(buildDraft(s, ctx).draft).toEqual({
      accountId: 7,
      tradeDate: '2026-12-03',
      tradeTime: '10:15',
      type: 'STOP_LOSS',
      notes: null,
      securityId: 1,
      quantity: 5,
      price: 90,
      currency: 'USD',
      orderExpiryDate: '2027-01-03',
      orderStatus: 'ACTIVE',
      orderIsManual: true,
    });
    expect(buildDraft(s, { ...ctx, available: dec(4) }).errors.quantity?.code).toBe('exceeds_holding');
    expect(buildDraft({ ...s, orderStatus: 'EXECUTED' }, { ...ctx, available: dec(4) }).errors).toEqual({});
  });

  it('TRAILING_STOP_LOSS: price is the computed trigger', () => {
    const r = buildDraft(base({ type: 'TRAILING_STOP_LOSS', securityId: 1, quantity: '1', price: 'ignored', tslRefPrice: '600', tslStepValue: '8' }), ctx);
    expect(r.draft).toMatchObject({ price: 552, tslRefPrice: 600, tslStepType: 'PERCENT', tslStepValue: 8 });
  });

  it('FX_CONVERSION: both currencies and the three numbers', () => {
    const r = buildDraft(base({ type: 'FX_CONVERSION', fxFromCurrency: 'USD', fxFromAmount: '100', fxRateIlsPerUsd: '3.2', fxToAmount: '320' }), ctx);
    expect(r.draft).toEqual({
      accountId: 7,
      tradeDate: '2026-12-03',
      tradeTime: '10:15',
      type: 'FX_CONVERSION',
      notes: null,
      fxFromCurrency: 'USD',
      fxToCurrency: 'ILS',
      fxFromAmount: 100,
      fxRateIlsPerUsd: 3.2,
      fxToAmount: 320,
    });
  });

  it('ACCOUNT_RESET edit round-trips through the form', () => {
    const tx = { ...mkTx({ type: 'ACCOUNT_RESET', accountId: 7, tradeDate: '2026-11-01', tradeTime: '08:00', resetCashIls: 100, resetCashUsd: -5 }), notes: 'n', sourceHash: null, importBatchId: null } as TxRecord;
    const r = buildDraft(formStateFromTx(tx), ctx);
    expect(r.draft).toEqual({ accountId: 7, tradeDate: '2026-11-01', tradeTime: '08:00', type: 'ACCOUNT_RESET', notes: 'n', resetCashIls: 100, resetCashUsd: -5 });
  });

  it('missing account and non-numeric input are reported', () => {
    const r = buildDraft(base({ accountId: null, securityId: 1, quantity: 'abc', price: '1' }), ctx);
    expect(r.draft).toBeNull();
    expect(r.errors).toEqual({ accountId: { code: 'required' }, quantity: { code: 'invalid' } });
  });
});

describe('formStateFromTx', () => {
  it('keeps the stored order fields and expiry', () => {
    const tx = {
      ...mkTx({ type: 'TRAILING_STOP_LOSS', accountId: 7, securityId: 1, quantity: 2, price: 552, tslRefPrice: 600, tslStepType: 'PERCENT', tslStepValue: 8, orderExpiryDate: '2026-12-20', orderStatus: 'ACTIVE', orderIsManual: true }),
      notes: null,
      sourceHash: null,
      importBatchId: null,
    } as TxRecord;
    const s = formStateFromTx(tx, 3.7);
    expect(s).toMatchObject({ type: 'TRAILING_STOP_LOSS', quantity: '2', price: '552', tslRefPrice: '600', tslStepValue: '8', orderExpiryDate: '2026-12-20', orderIsManual: true, tradeTime: '', fxRateIlsPerUsd: '3.7' });
  });
});

describe('parsePrefill', () => {
  it('reads the links from other screens', () => {
    expect(parsePrefill(new URLSearchParams('type=SELL&account=3&security=9&quantity=12.5'))).toEqual({
      type: 'SELL',
      accountId: 3,
      securityId: 9,
      quantity: 12.5,
    });
    expect(parsePrefill(new URLSearchParams('type=ACCOUNT_RESET&account=x&quantity=-1'))).toEqual({
      type: undefined,
      accountId: undefined,
      securityId: undefined,
      quantity: undefined,
    });
  });
});

describe('effectNotes', () => {
  it('lists what the save did', () => {
    const notes = effectNotes({
      id: 1,
      createdOrderId: 2,
      updatedOrderId: null,
      executedOrderId: null,
      cancelledOrderIds: [3, 4],
      reducedOrders: [{ orderId: 5, from: 10, to: 4 }],
      negativeCash: { USD: -12.5 },
    });
    // The Stop Loss created with a BUY is not reported (owner request, 2026-12-09).
    expect(notes.map((n) => n.key)).toEqual(['effects.cancelledOrders', 'effects.reducedOrder', 'negativeCash']);
    expect(notes[0]!.params).toEqual({ count: 2 });
    expect(notes[2]).toEqual({ key: 'negativeCash', kind: 'warning', params: { currency: 'USD', amount: -12.5 } });
  });
});

describe('Buy with Stop Loss on edit', () => {
  const buyTx = { ...mkTx({ type: 'BUY', accountId: 7, securityId: 1, quantity: 10, price: 50, tradeDate: '2026-11-01' }), notes: null, sourceHash: null, importBatchId: null, sourceBuyId: null } as TxRecord;

  it('formStateFromTx loads the linked order into the Stop Loss fields', () => {
    const s = formStateFromTx(buyTx, null, { price: 45, orderExpiryDate: '2026-12-20', orderIsManual: true });
    expect(s).toMatchObject({ slPrice: '45', slExpiryDate: '2026-12-20', slIsManual: true });
    expect(formStateFromTx(buyTx, null, null).slPrice).toBe('');
  });

  it('an empty Stop Loss price on a BUY sends null (cancel the linked order)', () => {
    const r = buildDraft(base({ securityId: 1, quantity: '1', price: '1', slPrice: '' }), ctx);
    expect(r.options).toEqual({ withStopLoss: null });
  });
});

describe('withTradePrefill', () => {
  const info = { currentPrice: 123.5, available: dec(40) };
  const none = { price: false, quantity: false };

  it('SELL: price from the current price, quantity = available', () => {
    const s = withTradePrefill(base({ type: 'SELL', securityId: 1 }), info, none, false);
    expect(s).toMatchObject({ price: '123.5', quantity: '40' });
  });

  it('BUY: price only', () => {
    const s = withTradePrefill(base({ type: 'BUY', securityId: 1, quantity: '' }), info, none, false);
    expect(s).toMatchObject({ price: '123.5', quantity: '' });
  });

  it('keeps fields the owner typed, unless the security changed', () => {
    const typed = base({ type: 'SELL', securityId: 1, price: '99', quantity: '5' });
    expect(withTradePrefill(typed, info, { price: true, quantity: true }, false)).toMatchObject({ price: '99', quantity: '5' });
    expect(withTradePrefill(typed, info, { price: true, quantity: true }, true)).toMatchObject({ price: '123.5', quantity: '40' });
  });

  it('leaves the fields when there is nothing to fill', () => {
    const s = base({ type: 'SELL', securityId: 1, price: '', quantity: '' });
    expect(withTradePrefill(s, { currentPrice: null, available: dec(0) }, none, true)).toMatchObject({ price: '', quantity: '' });
    expect(withTradePrefill(base({ type: 'DEPOSIT' }), info, none, true)).toEqual(base({ type: 'DEPOSIT' }));
  });
});
