// Pure logic of the Add / Edit Transaction form (spec §9.4): form state, which fields a type
// shows, the computed total, currency conversion recalculation and building the TxDraft.
import { addMonths } from '../../../domain/dates';
import { evaluateExpression } from '../../../domain/expr';
import { conversionFromAmounts, conversionFromRate, otherCurrency } from '../../../domain/fx';
import { quantityHeld, type Holding } from '../../../domain/holdings';
import { dec, moneyCurrencyOf, toMoney, type Decimal } from '../../../domain/money';
import { defaultOrderExpiry, trailingTrigger } from '../../../domain/orders';
import { TX_TYPES, type Currency, type OrderStatus, type QuoteUnit, type Tx, type TxType } from '../../../domain/types';
import type { TxRecord } from '../../../db/repositories/rows';
import type { SaveEffects, SaveOptions, TxDraft } from '../../../services/transactions';
import { parseNumberInput } from '../../format';

/** Types offered in the form: Account Update is started from Account Management. */
export const FORM_TYPES: readonly TxType[] = TX_TYPES.filter((t) => t !== 'ACCOUNT_RESET');

export const isTradeType = (t: TxType) => t === 'BUY' || t === 'SELL';
export const isOrderType = (t: TxType) => t === 'STOP_LOSS' || t === 'TRAILING_STOP_LOSS';
export const isCashType = (t: TxType) => t === 'DEPOSIT' || t === 'WITHDRAWAL' || t === 'DIVIDEND' || t === 'TAX' || t === 'FEE';
/** SELL and orders pick only from securities held in the account. */
export const needsHeldSecurity = (t: TxType) => t === 'SELL' || isOrderType(t);

export interface TxFormState {
  accountId: number | null;
  tradeDate: string;
  tradeTime: string;
  type: TxType;
  securityId: number | null;
  quantity: string;
  /** Per unit in the security's quote unit (agorot for ILA). For STOP_LOSS: the stop price. */
  price: string;
  /** Money currency of cash types (security actions derive it). */
  currency: Currency;
  commission: string;
  otherFee: string;
  /** Cash types: an expression (spec §8.9). */
  amount: string;
  fxFromCurrency: Currency;
  fxFromAmount: string;
  fxRateIlsPerUsd: string;
  fxToAmount: string;
  orderExpiryDate: string;
  orderStatus: OrderStatus;
  orderIsManual: boolean;
  tslRefPrice: string;
  tslStepType: 'PERCENT' | 'AMOUNT';
  tslStepValue: string;
  /** BUY: transferred in or held before the records began; no cash effect. */
  isOpening: boolean;
  /** SELL: a short sale, allowed beyond what is held (SPEC_ADDENDUM §N). */
  isShort: boolean;
  /** BUY with Stop Loss (spec §9.4 item 8). Empty = no order. */
  slPrice: string;
  slExpiryDate: string;
  slIsManual: boolean;
  resetCashIls: string;
  resetCashUsd: string;
  notes: string;
}

const numText = (n: number | null | undefined): string => (n === null || n === undefined ? '' : String(n));

export interface NewFormDefaults {
  today: string;
  now: string;
  accountId: number | null;
  type?: TxType;
  securityId?: number | null;
  quantity?: number | null;
  /** `tx.lastCommission`. */
  commission?: number | null;
  /** Current effective USD/ILS rate, for currency conversion. */
  rate?: number | null;
}

export function newFormState(d: NewFormDefaults): TxFormState {
  const expiry = defaultOrderExpiry(d.today);
  return {
    accountId: d.accountId,
    tradeDate: d.today,
    tradeTime: d.now,
    type: d.type ?? 'BUY',
    securityId: d.securityId ?? null,
    quantity: numText(d.quantity),
    price: '',
    currency: 'USD',
    commission: numText(d.commission ?? 0),
    otherFee: '0',
    amount: '',
    fxFromCurrency: 'ILS',
    fxFromAmount: '',
    fxRateIlsPerUsd: numText(d.rate),
    fxToAmount: '',
    orderExpiryDate: expiry,
    orderStatus: 'ACTIVE',
    orderIsManual: false,
    tslRefPrice: '',
    tslStepType: 'PERCENT',
    tslStepValue: '',
    isOpening: false,
    isShort: false,
    slPrice: '',
    slExpiryDate: expiry,
    slIsManual: false,
    resetCashIls: '',
    resetCashUsd: '',
    notes: '',
  };
}

/**
 * The form state for editing a stored transaction. A BUY shows its Stop Loss order (the ACTIVE
 * order linkedStopLoss finds) in the "Buy with Stop Loss" fields, so saving updates that order.
 */
export function formStateFromTx(
  tx: TxRecord,
  rate?: number | null,
  stopLoss?: Pick<Tx, 'price' | 'orderExpiryDate' | 'orderIsManual'> | null,
): TxFormState {
  const base = newFormState({ today: tx.tradeDate, now: tx.tradeTime ?? '', accountId: tx.accountId, type: tx.type, rate });
  const sl = tx.type === 'BUY' && stopLoss ? stopLoss : null;
  return {
    ...base,
    ...(sl ? { slPrice: numText(sl.price), slExpiryDate: sl.orderExpiryDate ?? base.slExpiryDate, slIsManual: sl.orderIsManual } : {}),
    tradeTime: tx.tradeTime ?? '',
    securityId: tx.securityId,
    quantity: numText(tx.quantity),
    price: numText(tx.price),
    currency: tx.currency ?? 'USD',
    commission: numText(tx.commission),
    otherFee: numText(tx.otherFee),
    amount: isCashType(tx.type) ? numText(tx.amount) : '',
    fxFromCurrency: tx.fxFromCurrency ?? base.fxFromCurrency,
    fxFromAmount: numText(tx.fxFromAmount),
    fxRateIlsPerUsd: tx.type === 'FX_CONVERSION' ? numText(tx.fxRateIlsPerUsd) : base.fxRateIlsPerUsd,
    fxToAmount: numText(tx.fxToAmount),
    orderExpiryDate: tx.orderExpiryDate ?? base.orderExpiryDate,
    orderStatus: tx.orderStatus ?? 'ACTIVE',
    orderIsManual: tx.orderIsManual,
    isOpening: tx.isOpening,
    isShort: Boolean(tx.isShort),
    tslRefPrice: numText(tx.tslRefPrice),
    tslStepType: tx.tslStepType ?? 'PERCENT',
    tslStepValue: numText(tx.tslStepValue),
    resetCashIls: numText(tx.resetCashIls),
    resetCashUsd: numText(tx.resetCashUsd),
    notes: tx.notes ?? '',
  };
}

/**
 * "Add": the form stays open with the same account and type; every other field is reset
 * (date and time to now, commission to the last one entered).
 */
export function nextEntryState(prev: TxFormState, d: Omit<NewFormDefaults, 'accountId' | 'type'>): TxFormState {
  return newFormState({ ...d, accountId: prev.accountId, type: prev.type });
}

/** When the trade date changes, untouched expiry dates follow it (one month ahead). */
export function withTradeDate(s: TxFormState, date: string, expiryTouched: boolean, slExpiryTouched: boolean): TxFormState {
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(date);
  const expiry = valid ? addMonths(date, 1) : null;
  return {
    ...s,
    tradeDate: date,
    orderExpiryDate: expiry && !expiryTouched ? expiry : s.orderExpiryDate,
    slExpiryDate: expiry && !slExpiryTouched ? expiry : s.slExpiryDate,
  };
}

/** Which inputs the form shows for a type (spec §4 table, §9.4). */
export interface VisibleFields {
  security: boolean;
  /** Security may be left empty (DIVIDEND). */
  securityOptional: boolean;
  quantity: boolean;
  price: boolean;
  /** Read-only derived currency (security actions) vs. selectable (cash types). */
  currency: 'derived' | 'select' | 'none';
  fees: boolean;
  amount: boolean;
  total: boolean;
  fx: boolean;
  order: boolean;
  trailing: boolean;
  stopLossOnBuy: boolean;
  reset: boolean;
}

export function visibleFields(type: TxType): VisibleFields {
  const trade = isTradeType(type);
  const order = isOrderType(type);
  const cash = isCashType(type);
  return {
    security: trade || order || type === 'DIVIDEND',
    securityOptional: type === 'DIVIDEND',
    quantity: trade || order,
    price: trade || type === 'STOP_LOSS',
    currency: trade || order ? 'derived' : cash ? 'select' : 'none',
    fees: trade,
    amount: cash,
    total: trade,
    fx: type === 'FX_CONVERSION',
    order,
    trailing: type === 'TRAILING_STOP_LOSS',
    stopLossOnBuy: type === 'BUY',
    reset: type === 'ACCOUNT_RESET',
  };
}

/** Parses a typed number: null when empty, undefined when not a number. */
export const parseNum = parseNumberInput;

/** The read-only total of a BUY/SELL in money: BUY gross + fees, SELL gross − fees. */
export function tradeTotal(
  type: TxType,
  quantity: string,
  price: string,
  unit: QuoteUnit,
  commission: string,
  otherFee: string,
): Decimal | null {
  const q = parseNum(quantity);
  const p = parseNum(price);
  if (q === null || q === undefined || p === undefined) return null;
  const gross = dec(q).times(toMoney(p ?? 0, unit));
  const fees = dec(parseNum(commission) ?? 0).plus(parseNum(otherFee) ?? 0);
  if (type === 'BUY') return gross.plus(fees);
  if (type === 'SELL') return gross.minus(fees);
  return null;
}

/** Live trailing trigger from the typed reference and step, or null while incomplete. */
export function trailingTriggerOf(s: Pick<TxFormState, 'tslRefPrice' | 'tslStepType' | 'tslStepValue'>): Decimal | null {
  const ref = parseNum(s.tslRefPrice);
  const step = parseNum(s.tslStepValue);
  if (ref === null || ref === undefined || step === null || step === undefined) return null;
  return trailingTrigger(ref, s.tslStepType, step);
}

export type AmountEval =
  | { kind: 'empty' }
  | { kind: 'ok'; value: Decimal }
  | { kind: 'error'; error: string; position: number };

export function evalAmount(text: string): AmountEval {
  if (text.trim() === '') return { kind: 'empty' };
  const r = evaluateExpression(text);
  return r.ok ? { kind: 'ok', value: r.value } : { kind: 'error', error: r.error, position: r.position };
}

// ---- Currency conversion (spec §8.5) ----

type FxPart = Pick<TxFormState, 'fxFromCurrency' | 'fxFromAmount' | 'fxRateIlsPerUsd' | 'fxToAmount'>;

const positive = (text: string): number | null => {
  const n = parseNum(text);
  return n !== null && n !== undefined && n > 0 ? n : null;
};

/** From-amount, from-currency or rate typed: the to-amount follows the rate. */
export function fxRecalcFromRate<T extends FxPart>(s: T): T {
  const from = positive(s.fxFromAmount);
  const rate = positive(s.fxRateIlsPerUsd);
  if (from === null || rate === null) return s;
  return { ...s, fxToAmount: conversionFromRate(s.fxFromCurrency, from, rate).toAmount.toString() };
}

/** To-amount typed (the amount actually received): the rate is recomputed (6 dp). */
export function fxRecalcFromTo<T extends FxPart>(s: T): T {
  const from = positive(s.fxFromAmount);
  const to = positive(s.fxToAmount);
  if (from === null || to === null) return s;
  return { ...s, fxRateIlsPerUsd: conversionFromAmounts(s.fxFromCurrency, from, to).rate.toString() };
}

/** The read-only conversion factor: 1 ÷ rate for ILS→USD, rate for USD→ILS. */
export function fxFactor(s: FxPart): Decimal | null {
  const rate = positive(s.fxRateIlsPerUsd);
  if (rate === null) return null;
  return conversionFromRate(s.fxFromCurrency, 1, rate).factor;
}

// ---- Securities offered ----

export interface HeldOption {
  securityId: number;
  /** In the security's quote unit. */
  avgCost: Decimal | null;
  available: Decimal;
}

/**
 * Securities a SELL / order may use in an account: those held now, plus the edited
 * transaction's own security. Available = held, with the edited transaction left out
 * (an edited SELL adds its own quantity back, spec §8.2).
 */
export function heldOptions(
  txs: readonly Tx[],
  holdings: readonly Holding[],
  accountId: number | null,
  editing: Pick<Tx, 'id' | 'accountId' | 'securityId'> | null,
): Map<number, HeldOption> {
  const out = new Map<number, HeldOption>();
  if (accountId === null) return out;
  const ids = new Set(holdings.filter((h) => h.accountId === accountId && h.quantity.gt(0)).map((h) => h.securityId));
  if (editing?.securityId != null && editing.accountId === accountId) ids.add(editing.securityId);
  for (const id of ids) {
    const h = holdings.find((x) => x.accountId === accountId && x.securityId === id);
    out.set(id, {
      securityId: id,
      avgCost: h ? h.avgCost : null,
      available: availableQuantity(txs, accountId, id, editing?.id),
    });
  }
  return out;
}

export function availableQuantity(txs: readonly Tx[], accountId: number, securityId: number, excludeTxId?: number): Decimal {
  return quantityHeld(txs, accountId, securityId, excludeTxId);
}

// ---- Prefill of a trade when its security is chosen (owner request, 2026-12-09) ----

export interface TradePrefillInfo {
  /** The security's current price in its quote unit, or null when it has none. */
  currentPrice: number | null;
  /** SELL: the quantity available to sell (availableQuantity), or null when unknown. */
  available: Decimal | null;
}

/** Fields the owner typed since the last prefill. */
export interface PrefillTouched {
  price: boolean;
  quantity: boolean;
}

/**
 * BUY and SELL: the price becomes the security's current price; a SELL's quantity becomes the
 * available quantity. Everything stays editable. With `replace` (the security changed from another
 * one) the prefilled fields are replaced; otherwise (first choice, or a type change) only fields
 * the owner has not typed are filled. The commission follows the account's fee defaults separately
 * (useAutoCommission).
 */
export function withTradePrefill(s: TxFormState, info: TradePrefillInfo, touched: PrefillTouched, replace: boolean): TxFormState {
  if (!isTradeType(s.type) || s.securityId === null) return s;
  const next = { ...s };
  const free = (field: keyof PrefillTouched) => replace || !touched[field];
  if (free('price') && info.currentPrice !== null) next.price = String(info.currentPrice);
  if (s.type === 'SELL' && free('quantity') && info.available !== null && info.available.gt(0)) {
    next.quantity = info.available.toString();
  }
  return next;
}

// ---- Building the draft ----

export interface BuildContext {
  /** Quote unit per security, for the money currency. */
  unitOf: (securityId: number) => QuoteUnit | undefined;
  /** Available quantity for SELL / ACTIVE orders, or null when unknown. */
  available?: Decimal | null;
}

export interface BuildResult {
  draft: TxDraft | null;
  options: SaveOptions;
  /** Problems found before calling the service: field (draft path) → error code. */
  errors: Record<string, { code: string; params?: Record<string, string | number> }>;
}

/** Turns the form into the draft the service saves. Only the fields of the type are sent. */
export function buildDraft(s: TxFormState, ctx: BuildContext): BuildResult {
  const errors: BuildResult['errors'] = {};
  const options: SaveOptions = {};
  const f = visibleFields(s.type);

  const num = (path: string, text: string): number | null => {
    const n = parseNum(text);
    if (n === undefined) {
      errors[path] = { code: 'invalid' };
      return null;
    }
    return n;
  };

  if (s.accountId === null) errors.accountId = { code: 'required' };
  const draft: TxDraft = {
    accountId: s.accountId ?? 0,
    tradeDate: s.tradeDate,
    tradeTime: s.tradeTime.trim() === '' ? null : s.tradeTime.trim(),
    type: s.type,
    notes: s.notes.trim() === '' ? null : s.notes,
  };

  if (f.reset) {
    draft.resetCashIls = num('resetCashIls', s.resetCashIls);
    draft.resetCashUsd = num('resetCashUsd', s.resetCashUsd);
  }

  if (f.security) draft.securityId = s.securityId;
  if (f.quantity) draft.quantity = num('quantity', s.quantity);
  if (f.price) draft.price = num('price', s.price);
  if (f.currency === 'derived' && s.securityId !== null) {
    const unit = ctx.unitOf(s.securityId);
    if (unit) draft.currency = moneyCurrencyOf(unit);
  }
  if (f.fees) {
    draft.commission = num('commission', s.commission) ?? 0;
    draft.otherFee = num('otherFee', s.otherFee) ?? 0;
  }

  if (s.type === 'BUY') draft.isOpening = s.isOpening;
  if (s.type === 'SELL') draft.isShort = s.isShort;

  if (f.amount) {
    draft.currency = s.currency;
    const a = evalAmount(s.amount);
    if (a.kind === 'ok') draft.amount = a.value.toNumber();
    else if (a.kind === 'error') errors.amount = { code: 'expression', params: { position: a.position + 1 } };
    else draft.amount = null;
  }

  if (f.fx) {
    draft.fxFromCurrency = s.fxFromCurrency;
    draft.fxToCurrency = otherCurrency(s.fxFromCurrency);
    draft.fxFromAmount = num('fxFromAmount', s.fxFromAmount);
    draft.fxRateIlsPerUsd = num('fxRateIlsPerUsd', s.fxRateIlsPerUsd);
    draft.fxToAmount = num('fxToAmount', s.fxToAmount);
  }

  if (f.order) {
    draft.orderExpiryDate = s.orderExpiryDate.trim() === '' ? null : s.orderExpiryDate;
    draft.orderStatus = s.orderStatus;
    draft.orderIsManual = s.orderIsManual;
    if (f.trailing) {
      draft.tslRefPrice = num('tslRefPrice', s.tslRefPrice);
      draft.tslStepType = s.tslStepType;
      draft.tslStepValue = num('tslStepValue', s.tslStepValue);
      const trigger = trailingTriggerOf(s);
      draft.price = trigger ? trigger.toNumber() : null;
    }
  }

  // Quantity may not exceed what is held (SELL that is not short, and ACTIVE orders).
  const checksHolding = (s.type === 'SELL' && !s.isShort) || (f.order && s.orderStatus === 'ACTIVE');
  if (checksHolding && ctx.available && typeof draft.quantity === 'number' && dec(draft.quantity).gt(ctx.available)) {
    errors.quantity = { code: 'exceeds_holding', params: { available: ctx.available.toNumber() } };
  }

  // An empty Stop Loss price means "no order": an edited BUY's linked order is cancelled.
  if (f.stopLossOnBuy && s.slPrice.trim() === '') options.withStopLoss = null;
  if (f.stopLossOnBuy && s.slPrice.trim() !== '') {
    const p = parseNum(s.slPrice);
    if (p === undefined) errors.slPrice = { code: 'invalid' };
    else if (p !== null && !(p > 0)) errors.slPrice = { code: 'positive' };
    else if (p !== null) {
      options.withStopLoss = {
        price: p,
        expiryDate: s.slExpiryDate.trim() === '' ? undefined : s.slExpiryDate,
        isManual: s.slIsManual,
      };
    }
  }

  return { draft: Object.keys(errors).length ? null : draft, options, errors };
}

// ---- Query-string prefill (links from other screens) ----

export interface Prefill {
  type?: TxType;
  accountId?: number;
  securityId?: number;
  quantity?: number;
}

export function parsePrefill(params: URLSearchParams): Prefill {
  const int = (k: string) => {
    const n = Number(params.get(k));
    return params.has(k) && Number.isInteger(n) && n > 0 ? n : undefined;
  };
  const type = params.get('type');
  const q = Number(params.get('quantity'));
  return {
    type: type && (FORM_TYPES as readonly string[]).includes(type) ? (type as TxType) : undefined,
    accountId: int('account'),
    securityId: int('security'),
    quantity: params.has('quantity') && Number.isFinite(q) && q > 0 ? q : undefined,
  };
}

// ---- What the save did (shown to the owner) ----

export interface EffectNote {
  key: string;
  kind: 'info' | 'warning';
  params?: Record<string, string | number>;
}

export function effectNotes(e: SaveEffects): EffectNote[] {
  const notes: EffectNote[] = [];
  // A Stop Loss created or updated with a BUY is not reported: it always covers the whole
  // quantity bought, and the owner asked not to be interrupted by a confirmation for it.
  if (e.executedOrderId !== null) notes.push({ key: 'effects.executedOrder', kind: 'info' });
  if (e.cancelledOrderIds.length) notes.push({ key: 'effects.cancelledOrders', kind: 'info', params: { count: e.cancelledOrderIds.length } });
  for (const r of e.reducedOrders) notes.push({ key: 'effects.reducedOrder', kind: 'info', params: { from: r.from, to: r.to.toString() } });
  for (const [currency, amount] of Object.entries(e.negativeCash)) {
    if (amount !== undefined) notes.push({ key: 'negativeCash', kind: 'warning', params: { currency, amount } });
  }
  return notes;
}
