// Test helpers: compact builders for domain objects.
import type { OptionPosition, Security, Tx } from '../domain/types';

let nextId = 1;
export const resetIds = () => {
  nextId = 1;
};

export function mkTx(p: Partial<Tx> & Pick<Tx, 'type'>): Tx {
  return {
    id: nextId++,
    accountId: 1,
    tradeDate: '2026-01-01',
    tradeTime: null,
    securityId: null,
    quantity: null,
    price: null,
    currency: null,
    commission: 0,
    otherFee: 0,
    amount: null,
    fxFromCurrency: null,
    fxToCurrency: null,
    fxFromAmount: null,
    fxToAmount: null,
    fxRateIlsPerUsd: null,
    orderExpiryDate: null,
    orderStatus: null,
    tslRefPrice: null,
    tslStepType: null,
    tslStepValue: null,
    isOpening: false,
    orderIsManual: false,
    originOrderId: null,
    resetCashIls: null,
    resetCashUsd: null,
    ...p,
  };
}

export function mkSecurity(p: Partial<Security> & Pick<Security, 'id' | 'ticker'>): Security {
  return {
    name: p.ticker,
    exchange: 'NASDAQ',
    isCustom: false,
    quoteSymbol: p.ticker,
    currency: 'USD',
    currentPrice: null,
    ...p,
  };
}

export function mkOption(p: Partial<OptionPosition>): OptionPosition {
  return {
    id: nextId++,
    accountId: 1,
    underlyingSecurityId: 1,
    optionType: 'CALL',
    side: 'BUY',
    expiryDate: '2026-12-18',
    strike: 100,
    delta: 0.5,
    iv: 30,
    quantity: 1,
    openDate: '2026-11-01',
    openTime: null,
    openPrice: 1,
    openCommission: 0,
    closeDate: null,
    closeTime: null,
    closePrice: null,
    closeCommission: 0,
    closeReason: null,
    strategyId: null,
    notes: null,
    ...p,
  };
}

export const units = (...securities: Security[]) => new Map(securities.map((s) => [s.id, s]));

/** Decimal or number → fixed string, for readable assertions. */
export const fx2 = (d: { toFixed(n: number): string } | null | undefined) => (d ? d.toFixed(2) : null);
