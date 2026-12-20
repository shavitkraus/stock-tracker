// Domain types. Plain data as stored (numbers, ISO strings); the engine converts to Decimal.

export type Currency = 'USD' | 'ILS';
/** A security's quote unit. ILA = agorot (1/100 ILS). */
export type QuoteUnit = 'USD' | 'ILS' | 'ILA';

export const TX_TYPES = [
  'DEPOSIT',
  'WITHDRAWAL',
  'BUY',
  'SELL',
  'DIVIDEND',
  'TAX',
  'FEE',
  'FX_CONVERSION',
  'STOP_LOSS',
  'TRAILING_STOP_LOSS',
  'ACCOUNT_RESET',
] as const;
export type TxType = (typeof TX_TYPES)[number];

export const CASH_TYPES = ['DEPOSIT', 'WITHDRAWAL', 'DIVIDEND', 'TAX', 'FEE'] as const satisfies readonly TxType[];
export const ORDER_TYPES = ['STOP_LOSS', 'TRAILING_STOP_LOSS'] as const satisfies readonly TxType[];
export type OrderStatus = 'ACTIVE' | 'EXECUTED' | 'CANCELLED';

export interface Tx {
  id: number;
  accountId: number;
  tradeDate: string; // YYYY-MM-DD
  tradeTime: string | null; // HH:mm
  type: TxType;
  securityId: number | null;
  quantity: number | null;
  price: number | null; // per unit, in the security's quote unit
  currency: Currency | null;
  commission: number;
  otherFee: number;
  amount: number | null;
  fxFromCurrency: Currency | null;
  fxToCurrency: Currency | null;
  fxFromAmount: number | null;
  fxToAmount: number | null;
  fxRateIlsPerUsd: number | null;
  orderExpiryDate: string | null;
  orderStatus: OrderStatus | null;
  tslRefPrice: number | null;
  tslStepType: 'PERCENT' | 'AMOUNT' | null;
  tslStepValue: number | null;
  isOpening: boolean;
  /** SELL that may take the holding below zero: a short sale (SPEC_ADDENDUM §N). */
  isShort?: boolean;
  orderIsManual: boolean;
  originOrderId: number | null;
  resetCashIls: number | null;
  resetCashUsd: number | null;
}

export interface Security {
  id: number;
  name: string;
  ticker: string;
  exchange: 'TASE' | 'NYSE' | 'NASDAQ' | 'NYSE_ARCA' | 'NYSE_AMERICAN' | 'OTHER';
  isCustom: boolean;
  quoteSymbol: string | null;
  currency: QuoteUnit;
  currentPrice: number | null;
}

export interface Account {
  id: number;
  name: string;
  isActive: boolean;
}

export interface OptionPosition {
  id: number;
  accountId: number;
  underlyingSecurityId: number;
  optionType: 'CALL' | 'PUT';
  side: 'BUY' | 'SELL';
  expiryDate: string;
  strike: number;
  delta: number;
  iv: number;
  /** Signed number of contracts: positive = bought, negative = sold. */
  quantity: number;
  openDate: string;
  openTime: string | null;
  openPrice: number;
  openCommission: number;
  closeDate: string | null;
  closeTime: string | null;
  closePrice: number | null;
  closeCommission: number;
  closeReason: 'CLOSED' | 'EXPIRED' | null;
  strategyId: number | null;
  notes: string | null;
  /**
   * Manual prices (SPEC_ADDENDUM §D.7): the latest price per share in USD, the one entered before
   * it, and when the latest was set (ISO). Absent or null = no price entered.
   */
  lastPrice?: number | null;
  prevPrice?: number | null;
  lastPriceAt?: string | null;
}

/** One leg of the owner's own strategy, e.g. buy 2 CALL. */
export interface StrategyLeg {
  side: 'BUY' | 'SELL';
  type: 'CALL' | 'PUT';
  /** Contracts, a positive whole number. */
  quantity: number;
  note: string | null;
}

export type StrategyDirection = 'BULLISH' | 'BEARISH';

/** A named group of options (SPEC_ADDENDUM §D.4). */
export interface OptionStrategy {
  id: number;
  name: string;
  /** Own strategies: notes on executing it. Built-in ones: the owner's notes. */
  notes: string | null;
  /** direction, summary and legs: the owner's own strategies only (built-in ones use the catalogue). */
  direction: StrategyDirection | null;
  summary: string | null;
  legs: StrategyLeg[];
  /** Key of the built-in catalogue entry (strategyCatalog.ts); null for the owner's own strategies. */
  catalogKey: string | null;
  /** Shown in the Strategies list and the option form's strategy list. */
  visible: boolean;
}

/** "ALL" = every active account; a number = that account, active or not (spec §8.4). */
export type AccountFilter = 'ALL' | number;

export type TaskStatus = 'OPEN' | 'DONE' | 'CANCELLED';

/** A to-do about a security, optionally tied to one account (spec §9.7). */
export interface Task {
  id: number;
  securityId: number;
  accountId: number | null;
  dueDate: string;
  description: string;
  status: TaskStatus;
  /** ISO timestamp of "Mark done". */
  doneAt: string | null;
  doneNote: string | null;
  createdAt: string;
}

export type AlertDirection = 'ABOVE' | 'BELOW';

/** A watched security with an optional price alert in the security's quote unit (spec §9.6). */
export interface WatchItem {
  id: number;
  securityId: number;
  addedDate: string;
  alertPrice: number | null;
  alertDirection: AlertDirection | null;
  notes: string | null;
}
