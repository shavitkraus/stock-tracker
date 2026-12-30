// Transactions file of the existing system (`transactions_*.csv`) — spec §12.2 as amended by
// SPEC_ADDENDUM §C. Parsing and planning only; nothing is written here (see commit.ts).
//
// parseTransactionsFile() reads the file once (async: row hashes); planTransactions() is pure and
// cheap, so the preview calls it again after every choice the owner makes.
import { computeCash } from '../../domain/cash';
import { sortChrono } from '../../domain/chrono';
import { addMonths, isValidDate, nowInJerusalem } from '../../domain/dates';
import { isProbableDuplicate } from '../../domain/duplicates';
import { computeHoldings, findIntegrityViolations } from '../../domain/holdings';
import { dec, store6, storeMoney, toMoney, ZERO, type CurrencyPair, type Decimal } from '../../domain/money';
import { ORDER_TYPES, type Currency, type OptionPosition, type QuoteUnit, type Security, type Tx, type TxType } from '../../domain/types';
import type { TxRecord } from '../../db/repositories/rows';
import { ASSUMED_PURCHASE_DATE, suggestedTransferPrice } from './brokerCsv';
import { parseNumberCell, readTable, rowHashes } from './csv';

export const TX_HEADERS = {
  date: ['תאריך', 'Date'],
  time: ['שעה', 'Time'],
  account: ['חשבון', 'Account'],
  action: ['סוג פעולה', 'Action'],
  securityName: ['נייר ערך', 'Security'],
  ticker: ['טיקר', 'Ticker'],
  quantity: ['כמות', 'Quantity'],
  price: ['מחיר', 'Price'],
  // "סכום כולל": the transactions log's own Excel/CSV export (same meaning: commission included).
  amount: ['סכום', 'סכום כולל', 'Amount', 'Total amount'],
  currency: ['מטבע', 'Currency'],
} as const;
type Col = keyof typeof TX_HEADERS;
const REQUIRED: readonly Col[] = ['date', 'account', 'action', 'ticker', 'quantity', 'price', 'amount', 'currency'];

/** Action labels of the existing system (spec §12.2, extendable). */
export const ACTION_MAP: Record<string, TxType> = {
  'קניית נייר ערך': 'BUY',
  'מכירת נייר ערך': 'SELL',
  'הוראת Stop Loss': 'STOP_LOSS',
  'הפקדת כסף': 'DEPOSIT',
  'עדכון חשבון': 'ACCOUNT_RESET',
  'משיכת כסף': 'WITHDRAWAL',
  'קבלת דיבידנד': 'DIVIDEND',
  'תשלום מס': 'TAX',
  'עמלה': 'FEE',
  'המרת מטבע': 'FX_CONVERSION',
  'Trailing Stop Loss': 'TRAILING_STOP_LOSS',
  'הוראת Trailing Stop Loss': 'TRAILING_STOP_LOSS',
};

/**
 * Option pseudo-securities of the existing system (addendum §C, §D). Rows with these tickers are
 * not imported unless the ticker is a security in the database. The file spells one of them
 * `ALBA.O` (spec §12.2) while the addendum writes `ALAB.O`: both are listed.
 */
export const OPTION_PSEUDO_TICKERS = new Set(['YOS', 'CC', 'CSP', 'ALAB.O', 'ALBA.O', 'LSF', 'LEAPS']);

export const CLASSIFY_TYPES = ['DEPOSIT', 'WITHDRAWAL', 'DIVIDEND', 'TAX', 'FEE'] as const;
export type ClassifyType = (typeof CLASSIFY_TYPES)[number];
const CASH_TYPES = new Set<TxType>(CLASSIFY_TYPES);

export type TxRowStatus = 'ready' | 'excluded' | 'duplicate' | 'error' | 'needsInput' | 'skipped';
export type TxNeed = 'classification' | 'expiry' | 'balances' | 'opening' | 'commissionReview' | 'securityChoice';
export type CommissionFix = 'ADJUST_PRICE' | 'SKIP';

/** A pre-existing order the import will change (orphan-order rule, spec §8.6). */
export interface ExistingOrderEffect {
  orderId: number;
  accountName: string;
  securityId: number;
  action: 'CANCEL' | 'REDUCE';
  from: number;
  to: number;
}

export interface ParsedTxRow {
  /** 0-based index in file order (newest first in the existing system's export). */
  index: number;
  line: number;
  file: Record<Col, string>;
  hash: string;
}

export interface ParsedTxFile {
  fileName: string;
  missingColumns: string[];
  rows: ParsedTxRow[];
}

/** Reads the file and hashes every row (source_hash, spec §8.8). */
export async function parseTransactionsFile(text: string, fileName = ''): Promise<ParsedTxFile> {
  const table = readTable(text, TX_HEADERS);
  const missing = table.missing.filter((m) => REQUIRED.includes(m));
  if (missing.length) return { fileName, missingColumns: missing.map((m) => TX_HEADERS[m][0]), rows: [] };
  const hashes = await rowHashes(table.rows.map((r) => r.raw));
  return {
    fileName,
    missingColumns: [],
    rows: table.rows.map((r, index) => ({ index, line: r.line, file: r.values, hash: hashes[index]! })),
  };
}

/** Values of a transaction to save; the account is named (it may be created by the import). */
export interface PlannedTx {
  accountName: string;
  tradeDate: string;
  tradeTime: string | null;
  type: TxType;
  securityId: number | null;
  quantity: number | null;
  price: number | null;
  currency: Currency | null;
  commission: number;
  amount: number | null;
  orderExpiryDate: string | null;
  resetCashIls: number | null;
  resetCashUsd: number | null;
  isOpening: boolean;
  /** A sale without a purchase behind it (SPEC_ADDENDUM §S). */
  isShort?: boolean;
  notes: string | null;
  sourceHash: string | null;
}

export interface TxPlanRow extends ParsedTxRow {
  /** 0 = oldest: the order rows are processed and saved in. */
  seq: number;
  /** Type from the file label; null when the row needs classification. */
  fileType: TxType | null;
  status: TxRowStatus;
  /** Reason code for excluded / duplicate / error / skipped (namespace import:reason). */
  reason?: string;
  /** Inputs still missing for this row. */
  needs: TxNeed[];
  warnings: string[];
  accountName: string;
  securityId: number | null;
  /** Derived commission of a BUY/SELL (spec §12.2 rule 4), before review. */
  derivedCommission: number | null;
  /** Derived commission outside 0 … 1 % of gross + 5. */
  commissionFlag: boolean;
  /** Existing transaction this row probably duplicates (§8.8). */
  duplicateOf?: number;
  /** Prefilled or chosen order expiry (STOP_LOSS rows). */
  expiry?: string;
  /** Predicted order status after the import (orphan-order rule, §8.6). */
  orderOutcome?: 'ACTIVE' | 'CANCELLED' | 'REDUCED';
  /** For orderOutcome REDUCED: the quantity left after the import. */
  orderFinalQuantity?: number;
  /** The expiry is the one-month prefill (the owner has not set it). */
  expiryPrefilled?: boolean;
  /** Derived commission is negative: only 'adjust price' or 'skip' resolve it. */
  negativeCommission?: boolean;
  /** Price (quote unit, 6 dp) that makes quantity × price equal the file's amount. */
  adjustedPrice?: number;
  /** The file's amount (money, 2 dp) for a negative-commission row. */
  fileAmount?: number;
  /** Price from the file in the security's quote unit (before any adjustment). */
  filePrice?: number;
  /** Whether the owner may tick / untick it. */
  selectable: boolean;
  selected: boolean;
  tx?: PlannedTx;
}

export interface OpeningChoice {
  date: string;
  quantity: number;
  price: number;
}

export interface IncompleteHistory {
  /** `${accountName}|${securityId}` */
  key: string;
  accountName: string;
  securityId: number;
  /** Largest shortfall of the running quantity without an opening position. */
  shortfall: number;
  firstDate: string;
  suggestedDate: string;
  /** 10 % under the average sale price in the file, in the security's quote unit. */
  suggestedPrice: number;
  choice?: OpeningChoice | 'SKIP' | 'SHORT';
  /** Problem with the entered opening position: dateTooLate, stillNegative, invalid. */
  problem?: string;
}

export interface TxChoices {
  /** Row index → ticked. Overrides the default. */
  include?: Record<number, boolean>;
  classification?: Record<number, ClassifyType | 'SKIP'>;
  /** Row index → order expiry (YYYY-MM-DD). Prefilled with one month after the row date. */
  expiry?: Record<number, string>;
  balances?: Record<number, { ils: number; usd: number } | 'SKIP'>;
  /** SHORT marks the sales beyond the holding as short sales. */
  opening?: Record<string, OpeningChoice | 'SKIP' | 'SHORT'>;
  /** Sales without a purchase are marked short unless `opening` says otherwise. */
  assumeShort?: boolean;
  /** Row index → the owner accepted a flagged commission. */
  commissionOk?: Record<number, boolean>;
  /**
   * Row index → the owner's choice for a NEGATIVE derived commission: adjust the price so the cash
   * matches the file's amount (commission 0), or skip the row.
   */
  commissionFix?: Record<number, CommissionFix>;
  /** Unknown account name → create it (default true). */
  createAccount?: Record<string, boolean>;
  /** Ticker → security id, when the ticker exists on more than one exchange. */
  security?: Record<string, number>;
}

export interface TxPlanContext {
  accounts: readonly { id: number; name: string }[];
  securities: readonly (Security & { securityType?: string })[];
  /** Every existing transaction (for hashes, duplicates, holdings and cash). */
  transactions: readonly TxRecord[];
  options?: readonly OptionPosition[];
  /** Today in Asia/Jerusalem (YYYY-MM-DD); defaults to the current date. */
  today?: string;
}

export interface ReconPosition {
  accountName: string;
  securityId: number;
  quantity: Decimal;
  avgCost: Decimal;
}

export interface Reconciliation {
  rowsRead: number;
  toImport: number;
  openings: number;
  skipped: number;
  needingInput: number;
  byStatus: Record<TxRowStatus, number>;
  positions: ReconPosition[];
  cash: { accountName: string; cash: CurrencyPair }[];
  /** Orders predicted to stay active / end cancelled. */
  ordersActive: number;
  ordersCancelled: number;
  /** Imported orders predicted to stay active with a smaller quantity. */
  ordersReduced: number;
  /** Orders that exist before the import and will be cancelled / reduced by it. */
  existingOrdersCancelled: number;
  existingOrdersReduced: number;
}

export interface TxPlan {
  kind: 'transactions';
  fileName: string;
  missingColumns: string[];
  rows: TxPlanRow[];
  /** Account names not in the database, with the owner's create choice. */
  newAccounts: { name: string; create: boolean }[];
  /** Tickers on more than one exchange: candidates to choose from. */
  ambiguousTickers: { ticker: string; securityIds: number[]; chosen?: number }[];
  incomplete: IncompleteHistory[];
  /** Orders that exist before the import and that the orphan-order rule will cancel or reduce. */
  existingOrders: ExistingOrderEffect[];
  /** Opening positions to save (resolved incomplete histories). */
  openings: PlannedTx[];
  recon: Reconciliation;
  /** True when every ticked row has its inputs: the Import button may be enabled. */
  ready: boolean;
}

// ------------------------------------------------------------------------------------ helpers

function parseDate(v: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v.trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return isValidDate(iso) ? iso : null;
}

function parseTime(v: string): string | null {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(v.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1]!.padStart(2, '0')}:${m[2]}`;
}

function parseCurrency(v: string): Currency | null {
  const c = v.trim().toUpperCase();
  return c === 'USD' || c === 'ILS' ? c : null;
}

/** Decimal straight from the cell text (floating-point noise kept until rounding, rule 2). */
function decCell(v: string): Decimal | null {
  const n = parseNumberCell(v);
  return n === null || n === undefined ? null : dec(v.replace(/[\s$₪,]/g, ''));
}

const NEW_ID_BASE = 1_000_000_000;

function plannedToTx(p: PlannedTx, id: number, accountId: number): Tx {
  return {
    id,
    accountId,
    tradeDate: p.tradeDate,
    tradeTime: p.tradeTime,
    type: p.type,
    securityId: p.securityId,
    quantity: p.quantity,
    price: p.price,
    currency: p.currency,
    commission: p.commission,
    otherFee: 0,
    amount: p.amount,
    fxFromCurrency: null,
    fxToCurrency: null,
    fxFromAmount: null,
    fxToAmount: null,
    fxRateIlsPerUsd: null,
    orderExpiryDate: p.orderExpiryDate,
    orderStatus: p.type === 'STOP_LOSS' ? 'ACTIVE' : null,
    tslRefPrice: null,
    tslStepType: null,
    tslStepValue: null,
    isOpening: p.isOpening,
    isShort: p.isShort ?? false,
    orderIsManual: false,
    originOrderId: null,
    resetCashIls: p.resetCashIls,
    resetCashUsd: p.resetCashUsd,
  };
}

function base(row: ParsedTxRow, seq: number): TxPlanRow {
  return {
    ...row,
    seq,
    fileType: ACTION_MAP[row.file.action.trim()] ?? null,
    status: 'ready',
    needs: [],
    warnings: [],
    accountName: row.file.account.trim(),
    securityId: null,
    derivedCommission: null,
    commissionFlag: false,
    selectable: true,
    selected: true,
  };
}

/** Commission rule 4: negative, or above 1 % of the gross plus 5, needs a review. */
export function commissionNeedsReview(commission: Decimal, gross: Decimal): boolean {
  return commission.lt(0) || commission.gt(gross.abs().times('0.01').plus(5));
}

// ------------------------------------------------------------------------------------ plan

/** Builds the preview of a transactions file against the current database snapshot. */
export function planTransactions(parsed: ParsedTxFile, ctx: TxPlanContext, choices: TxChoices = {}): TxPlan {
  const accountIds = new Map(ctx.accounts.map((a) => [a.name, a.id]));
  const securities = new Map(ctx.securities.map((s) => [s.id, s]));
  const byTicker = new Map<string, Security[]>();
  for (const s of ctx.securities) {
    const k = s.ticker.toUpperCase();
    byTicker.set(k, [...(byTicker.get(k) ?? []), s]);
  }
  const hashes = new Set(ctx.transactions.map((t) => t.sourceHash).filter(Boolean));
  const today = ctx.today ?? nowInJerusalem().date;

  // Oldest first: reverse file order, then a stable sort by date and time (rule 1).
  const chrono = [...parsed.rows].reverse();
  const dateOf = (r: ParsedTxRow) => parseDate(r.file.date) ?? '9999-12-31';
  const timeOf = (r: ParsedTxRow) => parseTime(r.file.time) ?? '99:99';
  chrono.sort((a, b) => dateOf(a).localeCompare(dateOf(b)) || timeOf(a).localeCompare(timeOf(b)));

  const newAccountNames = new Set<string>();
  const ambiguous = new Map<string, number[]>();
  const rows: TxPlanRow[] = chrono.map((r, seq) => buildRow(base(r, seq)));

  function buildRow(row: TxPlanRow): TxPlanRow {
    const f = row.file;
    const fail = (status: 'error' | 'excluded' | 'duplicate', reason: string) => {
      row.status = status;
      row.reason = reason;
      row.selectable = false;
      row.selected = false;
      return row;
    };
    if (hashes.has(row.hash)) return fail('duplicate', 'alreadyImported');

    const date = parseDate(f.date);
    if (!date) return fail('error', 'badDate');
    const time = f.time.trim() ? parseTime(f.time) : null;
    if (f.time.trim() && !time) row.warnings.push('badTime');
    if (!row.accountName) return fail('error', 'missingAccount');
    if (!accountIds.has(row.accountName)) newAccountNames.add(row.accountName);

    const ticker = f.ticker.trim();
    const tickerKey = ticker.toUpperCase();
    const listed = ticker ? byTicker.get(tickerKey) ?? [] : [];
    // A ticker on several exchanges: the row's currency decides, shekels = Tel Aviv, dollars = US (owner, 2026-12-30).
    const currency = parseCurrency(f.currency);
    const sameCurrency = listed.filter((s) => currency !== null && (s.currency === 'USD') === (currency === 'USD'));
    const candidates = sameCurrency.length ? sameCurrency : listed;
    if (ticker && OPTION_PSEUDO_TICKERS.has(tickerKey) && candidates.length === 0) return fail('excluded', 'option');

    const quantity = decCell(f.quantity);
    const price = decCell(f.price);
    const amount = decCell(f.amount);
    if ([f.quantity, f.price, f.amount].some((v) => parseNumberCell(v) === undefined)) return fail('error', 'badNumber');

    let type = row.fileType;
    const tradeLike = type === 'BUY' || type === 'SELL';
    const tx: PlannedTx = {
      accountName: row.accountName,
      tradeDate: date,
      tradeTime: time,
      type: type ?? 'DEPOSIT',
      securityId: null,
      quantity: null,
      price: null,
      currency: null,
      commission: 0,
      amount: null,
      orderExpiryDate: null,
      resetCashIls: null,
      resetCashUsd: null,
      isOpening: false,
      notes: null,
      sourceHash: row.hash,
    };

    // Buy / Sell with no security, or an unknown label: the owner classifies it (rule 10).
    if (type === null || (tradeLike && !ticker)) {
      const choice = choices.classification?.[row.index];
      if (!choice) {
        row.needs.push('classification');
        row.tx = undefined;
        return row;
      }
      if (choice === 'SKIP') {
        row.status = 'skipped';
        row.reason = 'ownerSkipped';
        row.selected = false;
        return row;
      }
      if (!amount || !amount.gt(0)) return fail('error', 'badAmount');
      type = choice;
      tx.type = choice;
      tx.amount = storeMoney(amount);
      tx.currency = parseCurrency(f.currency) ?? 'USD';
      tx.notes = `Import: ${f.action.trim()}`;
      row.tx = tx;
      return row;
    }

    if (type === 'FX_CONVERSION' || type === 'TRAILING_STOP_LOSS') return fail('error', 'unsupportedType');

    if (CASH_TYPES.has(type)) {
      if (!amount || !amount.gt(0)) return fail('error', 'badAmount');
      tx.amount = storeMoney(amount);
      tx.currency = parseCurrency(f.currency);
      if (!tx.currency) return fail('error', 'badCurrency');
      if (type === 'DIVIDEND' && candidates.length === 1) tx.securityId = candidates[0]!.id;
      row.tx = tx;
      return row;
    }

    if (type === 'ACCOUNT_RESET') {
      tx.tradeTime = time ?? '00:00';
      const choice = choices.balances?.[row.index];
      if (!choice) row.needs.push('balances');
      else if (choice === 'SKIP') {
        row.status = 'skipped';
        row.reason = 'ownerSkipped';
        row.selected = false;
        return row;
      } else {
        tx.resetCashIls = storeMoney(choice.ils);
        tx.resetCashUsd = storeMoney(choice.usd);
      }
      row.tx = tx;
      return row;
    }

    // BUY / SELL / STOP_LOSS with a ticker.
    if (candidates.length === 0) return fail('error', 'unknownSecurity');
    let security: Security | undefined = candidates[0];
    if (candidates.length > 1) {
      ambiguous.set(tickerKey, candidates.map((c) => c.id));
      const chosen = choices.security?.[tickerKey];
      security = candidates.find((c) => c.id === chosen);
      if (!security) {
        row.needs.push('securityChoice');
        return row;
      }
    }
    tx.securityId = security!.id;
    row.securityId = security!.id;
    const unit: QuoteUnit = security!.currency;
    // The existing system writes TASE prices in shekels (addendum §B). A security stored in
    // agorot (ILA) gets the file price × 100, so price × quantity stays in its quote unit.
    const inUnit = (v: Decimal) => (unit === 'ILA' ? v.times(100) : v);
    if (!quantity || !quantity.gt(0)) return fail('error', 'badQuantity');
    // Rule 2: values are derived from the numbers as read, then stored rounded, so the holdings
    // checks below and the preview see exactly what the commit saves.
    tx.quantity = store6(quantity);

    if (type === 'STOP_LOSS') {
      if (!price || !price.gt(0)) return fail('error', 'badPrice');
      tx.price = store6(inUnit(price));
      row.filePrice = tx.price;
      const chosen = choices.expiry?.[row.index];
      const expiry = chosen ?? addMonths(date, 1);
      row.expiryPrefilled = chosen === undefined;
      // A prefilled expiry already in the past must be seen: the owner sets a date (rule 6).
      if (!isValidDate(expiry) || expiry < date || (row.expiryPrefilled && expiry < today)) {
        row.needs.push('expiry');
      }
      row.expiry = expiry;
      tx.orderExpiryDate = expiry;
      row.tx = tx;
      return row;
    }

    // BUY / SELL (rule 4): סכום includes the commission.
    const p = price ?? ZERO;
    if (!security!.isCustom && !p.gt(0)) return fail('error', 'badPrice');
    const priceInUnit = inUnit(p);
    tx.price = store6(priceInUnit);
    row.filePrice = tx.price;
    if (amount === null) {
      row.warnings.push('noAmount');
      row.derivedCommission = 0;
    } else {
      // Gross in money (toMoney turns agorot into shekels), from the unrounded file numbers.
      const gross = quantity.times(toMoney(priceInUnit, unit));
      const commission = dec(storeMoney(type === 'BUY' ? amount.minus(gross) : gross.minus(amount)));
      row.derivedCommission = commission.toNumber();
      if (commission.lt(0)) {
        // Never store a negative commission as 0 silently: adjust the price or skip (rule 4).
        row.commissionFlag = true;
        row.negativeCommission = true;
        const adjusted = store6(inUnit(amount.div(quantity)));
        row.adjustedPrice = adjusted;
        row.fileAmount = storeMoney(amount);
        const fix = choices.commissionFix?.[row.index];
        if (fix === 'SKIP') {
          row.status = 'skipped';
          row.reason = 'ownerSkipped';
          row.selected = false;
          return row;
        }
        if (fix === 'ADJUST_PRICE') {
          tx.price = adjusted;
          tx.commission = 0;
          tx.notes = `Import: price ${store6(priceInUnit)} adjusted to ${adjusted} so the cash matches the file (derived commission ${commission.toNumber()})`;
        } else row.needs.push('commissionReview');
      } else {
        if (commissionNeedsReview(commission, gross)) {
          row.commissionFlag = true;
          if (!choices.commissionOk?.[row.index]) row.needs.push('commissionReview');
        }
        tx.commission = commission.toNumber();
      }
    }
    row.tx = tx;
    return row;
  }

  // Unknown accounts: created unless the owner says no.
  const createAccount = (name: string) => choices.createAccount?.[name] ?? true;
  const syntheticIds = new Map<string, number>();
  [...newAccountNames].forEach((name, i) => syntheticIds.set(name, -(i + 1)));
  const accountIdOf = (name: string) => accountIds.get(name) ?? syntheticIds.get(name)!;
  const nameOfId = (id: number) => ctx.accounts.find((a) => a.id === id)?.name ?? String(id);

  for (const row of rows) {
    if (row.status !== 'ready') continue;
    if (newAccountNames.has(row.accountName) && !createAccount(row.accountName)) {
      row.status = 'skipped';
      row.reason = 'accountNotCreated';
      row.selected = false;
      row.selectable = false;
    }
  }

  // Probable duplicates against existing transactions (§8.8): skipped by default.
  for (const row of rows) {
    if (row.status !== 'ready' || !row.tx || !accountIds.has(row.accountName)) continue;
    const candidate = plannedToTx(row.tx, 0, accountIds.get(row.accountName)!);
    const dup = ctx.transactions.find((t) => isProbableDuplicate(candidate, t));
    if (dup) {
      row.duplicateOf = dup.id;
      row.warnings.push('probableDuplicate');
      row.selected = false;
    }
  }

  // The owner's ticks.
  for (const row of rows) {
    if (row.status !== 'ready' || !row.selectable) continue;
    const pick = choices.include?.[row.index];
    if (pick !== undefined) row.selected = pick;
    if (!row.selected) {
      row.status = row.duplicateOf !== undefined ? 'duplicate' : 'skipped';
      row.reason = row.duplicateOf !== undefined ? 'probableDuplicate' : 'unticked';
    }
  }

  // Incomplete history (rule 11): running quantity per account+security with the ticked trades.
  const existingTxs: readonly Tx[] = ctx.transactions;
  const active = () => rows.filter((r) => r.status === 'ready' && r.tx);
  const plannedTxs = (list: TxPlanRow[]) => list.map((r) => plannedToTx(r.tx!, NEW_ID_BASE + r.seq, accountIdOf(r.accountName)));

  const incomplete: IncompleteHistory[] = [];
  const openings: PlannedTx[] = [];
  {
    const trades = active().filter((r) => r.tx!.type === 'BUY' || r.tx!.type === 'SELL');
    const pairs = new Map<string, { accountName: string; securityId: number; rows: TxPlanRow[] }>();
    for (const r of trades) {
      const key = `${r.accountName}|${r.tx!.securityId}`;
      const entry = pairs.get(key) ?? { accountName: r.accountName, securityId: r.tx!.securityId!, rows: [] };
      entry.rows.push(r);
      pairs.set(key, entry);
    }
    const all = [...existingTxs, ...plannedTxs(trades)];
    for (const [key, pair] of pairs) {
      const accountId = accountIdOf(pair.accountName);
      const pairTxs = all.filter((t) => t.accountId === accountId && t.securityId === pair.securityId);
      const shortfall = maxShortfall(pairTxs);
      if (shortfall.lte(0)) continue;
      const firstDate = pair.rows.map((r) => r.tx!.tradeDate).sort()[0]!;
      const sales = pair.rows.filter((r) => r.tx!.type === 'SELL');
      const sold = sales.reduce((sum, r) => sum.plus(dec(r.tx!.quantity)), ZERO);
      const value = sales.reduce((sum, r) => sum.plus(dec(r.tx!.quantity).times(dec(r.tx!.price))), ZERO);
      const item: IncompleteHistory = {
        key,
        accountName: pair.accountName,
        securityId: pair.securityId,
        shortfall: shortfall.toNumber(),
        firstDate,
        suggestedDate: ASSUMED_PURCHASE_DATE,
        suggestedPrice: sold.isZero() ? 0 : suggestedTransferPrice(value.div(sold).toNumber()),
      };
      const choice = choices.opening?.[key] ?? (choices.assumeShort ? ('SHORT' as const) : undefined);
      item.choice = choice;
      if (choice === 'SKIP') {
        for (const r of rows) {
          if (r.status === 'ready' && r.accountName === pair.accountName && r.securityId === pair.securityId) {
            r.status = 'skipped';
            r.reason = 'securitySkipped';
          }
        }
      } else if (choice === 'SHORT') {
        // Purchases stay as they are; only a sale that does not fit what is held is a short one.
        let kept = [...existingTxs.filter((t) => t.accountId === accountId && t.securityId === pair.securityId), ...plannedTxs(pair.rows.filter((r) => r.tx!.type === 'BUY'))];
        for (const r of sales.sort((a, b) => a.seq - b.seq)) {
          if (findIntegrityViolations([...kept, ...plannedTxs([r])]).length > 0) r.tx = { ...r.tx!, isShort: true };
          kept = [...kept, ...plannedTxs([r])];
        }
      } else if (choice) {
        const security = securities.get(pair.securityId);
        const opening: PlannedTx = {
          accountName: pair.accountName,
          tradeDate: choice.date,
          tradeTime: null,
          type: 'BUY',
          securityId: pair.securityId,
          quantity: choice.quantity,
          price: choice.price,
          currency: null,
          commission: 0,
          amount: null,
          orderExpiryDate: null,
          resetCashIls: null,
          resetCashUsd: null,
          isOpening: true,
          notes: 'Opening position (import)',
          sourceHash: null,
        };
        if (!isValidDate(choice.date) || !(choice.quantity > 0) || !(security?.isCustom || choice.price > 0)) item.problem = 'invalid';
        else if (choice.date >= firstDate) item.problem = 'dateTooLate';
        else {
          const withOpening = [...pairTxs, plannedToTx(opening, NEW_ID_BASE - 1, accountId)];
          if (maxShortfall(withOpening).gt(0)) item.problem = 'stillNegative';
        }
        if (!item.problem) openings.push(opening);
      }
      if (choice !== 'SKIP' && (!choice || item.problem)) {
        for (const r of pair.rows) if (!r.needs.includes('opening')) r.needs.push('opening');
      }
      incomplete.push(item);
    }
  }

  // Orders (§8.6): an order's quantity may not exceed what is held when it is saved, and after
  // every trade the orphan-order rule cancels the pair's active orders when the position is closed
  // or reduces those above the quantity left. Simulated in commit order (openings first, then the
  // rows oldest first) for the imported orders and for orders that already exist.
  const existingOrders: ExistingOrderEffect[] = [];
  {
    interface SimOrder {
      pair: string;
      from: Decimal;
      qty: Decimal;
      cancelled: boolean;
      row?: TxPlanRow;
      existing?: Tx;
    }
    const pairOf = (accountId: number, securityId: number) => `${accountId}|${securityId}`;
    const held = new Map<string, Decimal>();
    const addTrade = (t: Pick<Tx, 'type' | 'quantity'>, pair: string) => {
      const q = held.get(pair) ?? ZERO;
      held.set(pair, t.type === 'BUY' ? q.plus(dec(t.quantity)) : q.minus(dec(t.quantity)));
    };
    for (const t of existingTxs) {
      if ((t.type === 'BUY' || t.type === 'SELL') && t.securityId !== null) addTrade(t, pairOf(t.accountId, t.securityId));
    }
    const orders: SimOrder[] = existingTxs
      .filter((t) => (ORDER_TYPES as readonly string[]).includes(t.type) && t.orderStatus === 'ACTIVE' && t.securityId !== null)
      .map((t) => ({ pair: pairOf(t.accountId, t.securityId!), from: dec(t.quantity), qty: dec(t.quantity), cancelled: false, existing: t }));
    const settle = (pair: string) => {
      const remaining = held.get(pair) ?? ZERO;
      for (const o of orders) {
        if (o.pair !== pair || o.cancelled) continue;
        if (remaining.lte(0)) o.cancelled = true;
        else if (o.qty.gt(remaining)) o.qty = remaining;
      }
    };
    for (const o of openings) {
      const pair = pairOf(accountIdOf(o.accountName), o.securityId!);
      addTrade(o, pair);
      settle(pair);
    }
    for (const row of active().sort((a, b) => a.seq - b.seq)) {
      const t = row.tx!;
      if (t.securityId === null) continue;
      const pair = pairOf(accountIdOf(row.accountName), t.securityId);
      if (t.type === 'BUY' || t.type === 'SELL') {
        addTrade(t, pair);
        settle(pair);
      } else if (t.type === 'STOP_LOSS' && !row.needs.length) {
        if (dec(t.quantity).gt(held.get(pair) ?? ZERO)) {
          row.status = 'error';
          row.reason = 'orderExceedsHolding';
          row.selectable = false;
          row.selected = false;
          continue;
        }
        orders.push({ pair, from: dec(t.quantity), qty: dec(t.quantity), cancelled: false, row });
      }
    }
    for (const o of orders) {
      const reducedBy = o.qty.lt(o.from);
      if (o.row) {
        o.row.orderOutcome = o.cancelled ? 'CANCELLED' : reducedBy ? 'REDUCED' : 'ACTIVE';
        if (!o.cancelled && reducedBy) o.row.orderFinalQuantity = store6(o.qty);
      } else if (o.existing && (o.cancelled || reducedBy)) {
        existingOrders.push({
          orderId: o.existing.id,
          accountName: nameOfId(o.existing.accountId),
          securityId: o.existing.securityId!,
          action: o.cancelled ? 'CANCEL' : 'REDUCE',
          from: o.from.toNumber(),
          to: o.cancelled ? o.from.toNumber() : store6(o.qty),
        });
      }
    }
  }

  for (const row of rows) if (row.status === 'ready' && row.needs.length) row.status = 'needsInput';

  // Reconciliation (rule 13): existing + planned, through the domain engine.
  const finalPlanned = rows.filter((r) => r.status === 'ready' && r.tx);
  const affected = new Set([...finalPlanned.map((r) => r.accountName), ...openings.map((o) => o.accountName)]);
  const affectedIds = new Set([...affected].map(accountIdOf));
  const simTxs: Tx[] = [
    ...existingTxs.filter((t) => affectedIds.has(t.accountId)),
    ...openings.map((o, i) => plannedToTx(o, NEW_ID_BASE - 1 - i, accountIdOf(o.accountName))),
    ...plannedTxs(finalPlanned),
  ];
  const nameOf = new Map<number, string>([...accountIds].map(([n, id]) => [id, n] as [number, string]));
  for (const [n, id] of syntheticIds) nameOf.set(id, n);
  const holdings = [...computeHoldings(simTxs).values()];
  const cash = computeCash(simTxs, (ctx.options ?? []).filter((o) => affectedIds.has(o.accountId)), securities);
  const byStatus: Record<TxRowStatus, number> = { ready: 0, excluded: 0, duplicate: 0, error: 0, needsInput: 0, skipped: 0 };
  for (const r of rows) byStatus[r.status]++;

  // Sanity: the plan never leaves a negative holding (rule 11).
  const stillNegative = findIntegrityViolations(simTxs).length > 0;

  const recon: Reconciliation = {
    rowsRead: rows.length,
    toImport: byStatus.ready,
    openings: openings.length,
    skipped: byStatus.excluded + byStatus.duplicate + byStatus.error + byStatus.skipped,
    needingInput: byStatus.needsInput,
    byStatus,
    positions: holdings
      .map((h) => ({ accountName: nameOf.get(h.accountId) ?? String(h.accountId), securityId: h.securityId, quantity: h.quantity, avgCost: h.avgCost }))
      .sort((a, b) => a.accountName.localeCompare(b.accountName) || a.securityId - b.securityId),
    cash: [...affectedIds].map((id) => ({ accountName: nameOf.get(id) ?? String(id), cash: cash.get(id) ?? { ILS: ZERO, USD: ZERO } })),
    ordersActive: finalPlanned.filter((r) => r.orderOutcome === 'ACTIVE').length,
    ordersCancelled: finalPlanned.filter((r) => r.orderOutcome === 'CANCELLED').length,
    ordersReduced: finalPlanned.filter((r) => r.orderOutcome === 'REDUCED').length,
    existingOrdersCancelled: existingOrders.filter((o) => o.action === 'CANCEL').length,
    existingOrdersReduced: existingOrders.filter((o) => o.action === 'REDUCE').length,
  };

  return {
    kind: 'transactions',
    fileName: parsed.fileName,
    missingColumns: parsed.missingColumns,
    rows,
    newAccounts: [...newAccountNames].map((name) => ({ name, create: createAccount(name) })),
    ambiguousTickers: [...ambiguous].map(([ticker, securityIds]) => ({ ticker, securityIds, chosen: choices.security?.[ticker] })),
    incomplete,
    existingOrders,
    openings,
    recon,
    ready: parsed.missingColumns.length === 0 && byStatus.needsInput === 0 && !stillNegative && byStatus.ready > 0,
  };
}

/** −(lowest running quantity), or ≤ 0 when the history never goes negative. */
function maxShortfall(trades: readonly Tx[]): Decimal {
  let q = ZERO;
  let min = ZERO;
  for (const t of sortChrono(trades)) {
    if (t.type === 'BUY') q = q.plus(dec(t.quantity));
    else if (t.type === 'SELL') q = q.minus(dec(t.quantity));
    else continue;
    if (q.lt(min)) min = q;
  }
  return min.neg();
}
