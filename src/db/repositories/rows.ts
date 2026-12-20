// Mapping between snake_case rows and domain objects.
import type { Account, OptionPosition, Security, Tx } from '../../domain/types';
import type { Row } from '../protocol';
import type { Values } from '../sql';

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

/** A transaction as stored: the domain fields plus bookkeeping columns. */
export interface TxRecord extends Tx {
  notes: string | null;
  sourceHash: string | null;
  importBatchId: number | null;
  /** STOP_LOSS created with a BUY ("Buy with Stop Loss"): that BUY's id; otherwise null. */
  sourceBuyId: number | null;
}

export function txFromRow(r: Row): TxRecord {
  return {
    id: Number(r.id),
    accountId: Number(r.account_id),
    tradeDate: String(r.trade_date),
    tradeTime: str(r.trade_time),
    type: String(r.type) as Tx['type'],
    securityId: num(r.security_id),
    quantity: num(r.quantity),
    price: num(r.price),
    currency: str(r.currency) as Tx['currency'],
    commission: Number(r.commission ?? 0),
    otherFee: Number(r.other_fee ?? 0),
    amount: num(r.amount),
    fxFromCurrency: str(r.fx_from_currency) as Tx['fxFromCurrency'],
    fxToCurrency: str(r.fx_to_currency) as Tx['fxToCurrency'],
    fxFromAmount: num(r.fx_from_amount),
    fxToAmount: num(r.fx_to_amount),
    fxRateIlsPerUsd: num(r.fx_rate_ils_per_usd),
    orderExpiryDate: str(r.order_expiry_date),
    orderStatus: str(r.order_status) as Tx['orderStatus'],
    tslRefPrice: num(r.tsl_ref_price),
    tslStepType: str(r.tsl_step_type) as Tx['tslStepType'],
    tslStepValue: num(r.tsl_step_value),
    isOpening: Number(r.is_opening) === 1,
    isShort: Number(r.is_short ?? 0) === 1,
    orderIsManual: Number(r.order_is_manual) === 1,
    originOrderId: num(r.origin_order_id),
    resetCashIls: num(r.reset_cash_ils),
    resetCashUsd: num(r.reset_cash_usd),
    notes: str(r.notes),
    sourceHash: str(r.source_hash),
    importBatchId: num(r.import_batch_id),
    sourceBuyId: num(r.source_buy_id),
  };
}

export function txToValues(t: Omit<TxRecord, 'id'>): Values {
  return {
    account_id: t.accountId,
    trade_date: t.tradeDate,
    trade_time: t.tradeTime,
    type: t.type,
    security_id: t.securityId,
    quantity: t.quantity,
    price: t.price,
    currency: t.currency,
    commission: t.commission,
    other_fee: t.otherFee,
    amount: t.amount,
    fx_from_currency: t.fxFromCurrency,
    fx_to_currency: t.fxToCurrency,
    fx_from_amount: t.fxFromAmount,
    fx_to_amount: t.fxToAmount,
    fx_rate_ils_per_usd: t.fxRateIlsPerUsd,
    order_expiry_date: t.orderExpiryDate,
    order_status: t.orderStatus,
    tsl_ref_price: t.tslRefPrice,
    tsl_step_type: t.tslStepType,
    tsl_step_value: t.tslStepValue,
    is_opening: t.isOpening,
    is_short: Boolean(t.isShort),
    order_is_manual: t.orderIsManual,
    origin_order_id: t.originOrderId,
    reset_cash_ils: t.resetCashIls,
    reset_cash_usd: t.resetCashUsd,
    notes: t.notes,
    source_hash: t.sourceHash,
    import_batch_id: t.importBatchId,
    source_buy_id: t.sourceBuyId,
  };
}

export function securityFromRow(r: Row): Security {
  return {
    id: Number(r.id),
    name: String(r.name),
    ticker: String(r.ticker),
    exchange: String(r.exchange) as Security['exchange'],
    isCustom: Number(r.is_custom) === 1,
    quoteSymbol: str(r.quote_symbol),
    currency: String(r.currency) as Security['currency'],
    currentPrice: num(r.current_price),
  };
}

export function accountFromRow(r: Row): Account {
  return { id: Number(r.id), name: String(r.name), isActive: Number(r.is_active) === 1 };
}

export function optionFromRow(r: Row): OptionPosition {
  return {
    id: Number(r.id),
    accountId: Number(r.account_id),
    underlyingSecurityId: Number(r.underlying_security_id),
    optionType: String(r.option_type) as OptionPosition['optionType'],
    side: String(r.side) as OptionPosition['side'],
    expiryDate: String(r.expiry_date),
    strike: Number(r.strike),
    delta: Number(r.delta),
    iv: Number(r.iv),
    quantity: Number(r.quantity),
    openDate: String(r.open_date),
    openTime: str(r.open_time),
    openPrice: Number(r.open_price),
    openCommission: Number(r.open_commission ?? 0),
    closeDate: str(r.close_date),
    closeTime: str(r.close_time),
    closePrice: num(r.close_price),
    closeCommission: Number(r.close_commission ?? 0),
    closeReason: str(r.close_reason) as OptionPosition['closeReason'],
    strategyId: num(r.strategy_id),
    notes: str(r.notes),
    lastPrice: num(r.last_price),
    prevPrice: num(r.prev_price),
    lastPriceAt: str(r.last_price_at),
  };
}
