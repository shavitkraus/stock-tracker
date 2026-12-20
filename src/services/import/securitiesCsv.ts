// Securities file of the existing system (`stocks_*.csv`) — SPEC_ADDENDUM §B, which replaces
// spec §12.1. Parsing and planning only; nothing is written here (see commit.ts).
//
// Quote-symbol rule for TASE rows (the addendum leaves it open): only a STOCK whose ticker is
// plain Latin letters (e.g. TEVA, ESLT) gets `<TICKER>.TA`, and an index product named by its
// manager and fund number (HRL.F7, IS.FF702, MORE.S2) gets Yahoo's form with a dash, `HRL-F7.TA`
// (owner, 2026-12-16). Every other TASE row (mutual funds and tickers with other dots, digits, spaces,
// slashes or Hebrew letters) gets no quote symbol and keeps a manual price. The owner can add a
// symbol later in the security form.
import { lookupMaster, type MasterExchange, type MasterFile } from '../master';
import { dec, store6 } from '../../domain/money';
import { clean, parseNumberCell, readTable } from './csv';

export type ImportExchange = 'TASE' | 'NYSE' | 'NASDAQ' | 'NYSE_ARCA' | 'NYSE_AMERICAN' | 'OTHER';
export type SecurityKind = 'STOCK' | 'ETF' | 'BOND' | 'FUND' | 'OTHER';
export type QuoteUnitCode = 'USD' | 'ILS' | 'ILA';

export const US_EXCHANGE_CHOICES: readonly MasterExchange[] = ['NASDAQ', 'NYSE', 'NYSE_ARCA', 'NYSE_AMERICAN'];

export const SECURITIES_HEADERS = {
  name: ['שם', 'Name'],
  ticker: ['טיקר', 'Ticker'],
  referenceNo: ['מספר בורסה', 'Reference no.'],
  type: ['סוג', 'Type'],
  exchange: ['בורסה', 'Exchange'],
  currency: ['מטבע', 'Currency'],
  industry: ['תחום', 'Industry'],
  price: ['מחיר נוכחי', 'Current price'],
} as const;
type Col = keyof typeof SECURITIES_HEADERS;
const REQUIRED: readonly Col[] = ['ticker', 'type', 'exchange', 'currency'];

/** Type labels (extendable). `null` = an option: the row is not loaded (addendum §B, §D). */
export const TYPE_MAP: Record<string, SecurityKind | null> = {
  'מניה': 'STOCK',
  'etf': 'ETF',
  'קרן נאמנות': 'FUND',
  'אג"ח': 'BOND',
  'אחר': 'OTHER',
  'אופציה': null,
  'stock': 'STOCK',
  'bond': 'BOND',
  'fund': 'FUND',
  'mutual fund': 'FUND',
  'other': 'OTHER',
  'option': null,
};

/** Marked as an option in the file but really a stock (addendum §B). */
export const OPTION_ROWS_THAT_ARE_STOCKS = new Set(['QUBT']);

/** Exchange labels (case-insensitive, extendable). 'US' = a US listing whose exchange is unknown. */
export const EXCHANGE_MAP: Record<string, ImportExchange | 'US'> = {
  'תל אביב': 'TASE',
  'tase': 'TASE',
  'tel aviv stock exchange': 'TASE',
  'xtae': 'TASE',
  'nasdaq': 'NASDAQ',
  'nasdaq stock market': 'NASDAQ',
  'xnas': 'NASDAQ',
  'nyse': 'NYSE',
  'new york stock exchange': 'NYSE',
  'xnys': 'NYSE',
  'nyse arca': 'NYSE_ARCA',
  'nyse_arca': 'NYSE_ARCA',
  'arcx': 'NYSE_ARCA',
  'nyse american': 'NYSE_AMERICAN',
  'nyse_american': 'NYSE_AMERICAN',
  'xase': 'NYSE_AMERICAN',
  // The existing system wrote the currency into the exchange column for some rows (addendum §B).
  'usd': 'US',
};

/** Ticker typos in the owner's file (addendum §B). */
export const TICKER_CORRECTIONS: Record<string, string> = { OMDS: 'ONDS', POMY: 'PONY', NOV: 'NVO', TESM: 'TSEM' };

/** Non-TASE, non-US listings loaded as hand-priced custom securities (addendum §B). */
export const CUSTOM_TICKERS = new Set(['CSPX.LN', 'HAM:IUSQ']);

/**
 * Listings the owner stated in the addendum (§B: "MSFT → NASDAQ, SPY → NYSE_ARCA", "IWM one row,
 * NYSE_ARCA"). Used only when the master list is not available; the master list always wins.
 */
export const KNOWN_US_EXCHANGES: Record<string, MasterExchange> = { MSFT: 'NASDAQ', SPY: 'NYSE_ARCA', IWM: 'NYSE_ARCA' };

const CURRENCY_MAP: Record<string, QuoteUnitCode> = {
  usd: 'USD',
  ils: 'ILS',
  'ש"ח': 'ILS',
  ila: 'ILA',
  'ils penny': 'ILA',
  'אגורות': 'ILA',
};

export type UpdateField = 'price' | 'industry' | 'referenceNo' | 'quoteSymbol' | 'name' | 'securityType';
export const UPDATE_FIELDS: readonly UpdateField[] = ['price', 'industry', 'referenceNo', 'quoteSymbol', 'name', 'securityType'];
/** Fields ticked by default for securities that already exist (spec §12.1 rule 9 as amended). */
export const DEFAULT_UPDATE_FIELDS: readonly UpdateField[] = ['price', 'industry', 'referenceNo', 'quoteSymbol'];

export type SecurityRowStatus = 'new' | 'update' | 'unchanged' | 'merged' | 'excluded' | 'error' | 'needsChoice';

export interface Correction {
  kind: 'ticker' | 'exchange' | 'type' | 'custom' | 'merged' | 'name' | 'unit';
  from: string;
  to: string;
  /** Where the corrected value came from. */
  source: 'rule' | 'master' | 'known' | 'owner' | 'file';
}

/** The security the row will create or update. */
export interface SecurityDraftValues {
  name: string;
  ticker: string;
  exchange: ImportExchange;
  isCustom: boolean;
  quoteSymbol: string | null;
  currency: QuoteUnitCode;
  securityType: SecurityKind;
  industry: string | null;
  referenceNo: string | null;
}

export interface SecurityPlanRow {
  /** 0-based index among the data rows, in file order. */
  index: number;
  line: number;
  file: Record<Col, string>;
  status: SecurityRowStatus;
  /** Reason code for excluded / error / needsChoice / merged rows (namespace import:reason). */
  reason?: string;
  corrections: Correction[];
  /** Warning codes: notVerified, notInMaster, sameTickerOtherExchange, unknownType. */
  warnings: string[];
  draft?: SecurityDraftValues;
  /** Price from the file, in the security's quote unit; applied as a MANUAL price. */
  price: number | null;
  /** Exchange confirmed by the master list. */
  verified: boolean;
  existingId?: number;
  /** For status update: fields whose file value differs from the stored one. */
  changes: UpdateField[];
  mergedInto?: number;
  mergedFrom: number[];
  /**
   * For an existing security: whether its price is updated from the file unless the owner says
   * otherwise. False when the security is priced automatically (it already has a fresher price).
   */
  priceByDefault: boolean;
  /** Ticked by default in the preview. */
  defaultSelected: boolean;
}

export interface ExistingSecurity {
  id: number;
  name: string;
  ticker: string;
  exchange: string;
  isCustom: boolean;
  quoteSymbol: string | null;
  currency: string;
  securityType: string;
  industry: string | null;
  referenceNo: string | null;
  currentPrice: number | null;
  /** AUTO = the last price came from the quotes workflow. */
  priceSource?: 'AUTO' | 'MANUAL' | null;
  notes?: string | null;
}

export interface SecuritiesChoices {
  /** Exchange chosen by the owner for a needs-choice row (key: row index). */
  exchange?: Record<number, MasterExchange>;
}

export interface SecuritiesPlan {
  kind: 'securities';
  fileName: string;
  /** Required columns not found in the header row. */
  missingColumns: string[];
  masterAvailable: boolean;
  rows: SecurityPlanRow[];
  counts: Record<SecurityRowStatus, number> & { read: number };
}

const lower = (s: string) => s.trim().toLowerCase();

/** Manager and fund number, e.g. HRL.F7, IBI.f186, IS.FF702, MORE.S2. */
const FUND_NUMBER = /^[A-Z]{2,4}\.(F{1,2}|S)\d{1,3}$/i;
/** Tickers of that form that Yahoo does not have (checked 2026-12-16): a symbol would only fail. */
const NOT_ON_YAHOO = new Set(['MTF.F53', 'SI.FF101']);

/** TASE rule (see file header): a plain-letter STOCK ticker → `<TICKER>.TA`, anything else none. */
export function taseQuoteSymbol(ticker: string, type: SecurityKind): string | null {
  if (FUND_NUMBER.test(ticker)) return NOT_ON_YAHOO.has(ticker.toUpperCase()) ? null : `${ticker.toUpperCase().replace('.', '-')}.TA`;
  return type === 'STOCK' && /^[A-Z]+$/.test(ticker) ? `${ticker}.TA` : null;
}

interface Candidate {
  row: SecurityPlanRow;
  /** Exchange as given in the file ('US' = unknown US exchange). */
  given: ImportExchange | 'US';
  tickerCorrected: boolean;
  group: string;
  type: SecurityKind;
  currency: QuoteUnitCode;
}

function emptyRow(index: number, line: number, file: Record<Col, string>): SecurityPlanRow {
  return { index, line, file, status: 'new', corrections: [], warnings: [], price: null, verified: false, changes: [], mergedFrom: [], priceByDefault: true, defaultSelected: false };
}

function fail(row: SecurityPlanRow, status: 'error' | 'excluded', reason: string): SecurityPlanRow {
  row.status = status;
  row.reason = reason;
  return row;
}

/** Reads one file row into a candidate, or marks it excluded / error. */
function readRow(index: number, line: number, file: Record<Col, string>): Candidate | SecurityPlanRow {
  const row = emptyRow(index, line, file);
  let ticker = clean(file.ticker);
  if (!ticker) return fail(row, 'error', 'missingTicker');

  const typeLabel = lower(clean(file.type));
  let type: SecurityKind;
  if (typeLabel in TYPE_MAP) {
    const mapped = TYPE_MAP[typeLabel];
    if (mapped === null) {
      if (!OPTION_ROWS_THAT_ARE_STOCKS.has(ticker.toUpperCase())) return fail(row, 'excluded', 'option');
      type = 'STOCK';
      row.corrections.push({ kind: 'type', from: clean(file.type), to: 'STOCK', source: 'rule' });
    } else type = mapped ?? 'OTHER';
  } else {
    type = 'OTHER';
    if (typeLabel) row.warnings.push('unknownType');
  }

  const corrected = TICKER_CORRECTIONS[ticker.toUpperCase()];
  if (corrected) {
    row.corrections.push({ kind: 'ticker', from: ticker, to: corrected, source: 'rule' });
    ticker = corrected;
  }

  const currency = CURRENCY_MAP[lower(clean(file.currency))];
  if (!currency) return fail(row, 'error', 'unknownCurrency');

  const price = parseNumberCell(file.price);
  if (price === undefined) return fail(row, 'error', 'badPrice');
  row.price = price;

  const name = clean(file.name) || ticker;
  if (!clean(file.name)) row.warnings.push('nameMissing');
  const base = { name, ticker, industry: clean(file.industry) || null, referenceNo: clean(file.referenceNo) || null, securityType: type };

  if (CUSTOM_TICKERS.has(ticker.toUpperCase()) || ticker.includes(':')) {
    if (currency === 'ILA') return fail(row, 'error', 'unknownCurrency');
    row.corrections.push({ kind: 'custom', from: clean(file.exchange), to: 'OTHER', source: 'rule' });
    row.draft = { ...base, exchange: 'OTHER', isCustom: true, quoteSymbol: null, currency };
    return { row, given: 'OTHER', tickerCorrected: Boolean(corrected), group: `OTHER|${ticker}`, type, currency };
  }

  const given = EXCHANGE_MAP[lower(clean(file.exchange))];
  if (!given) return fail(row, 'error', 'unknownExchange');
  if (given === 'TASE') {
    // TASE prices in the file are shekels, not agorot (addendum §B).
    if (currency === 'USD') return fail(row, 'error', 'currencyExchange');
    row.draft = { ...base, exchange: 'TASE', isCustom: false, quoteSymbol: taseQuoteSymbol(ticker, type), currency };
    return { row, given, tickerCorrected: Boolean(corrected), group: `TASE|${ticker}`, type, currency };
  }
  if (given === 'OTHER') return fail(row, 'error', 'unknownExchange');
  if (currency !== 'USD') return fail(row, 'error', 'currencyExchange');
  const upper = ticker.toUpperCase();
  row.draft = { ...base, ticker: upper, exchange: given === 'US' ? 'NASDAQ' : given, isCustom: false, quoteSymbol: upper, currency };
  return { row, given, tickerCorrected: Boolean(corrected), group: `US|${upper}`, type, currency };
}

/** Folds the other rows of a group into the survivor (survivor values win, blanks filled). */
function mergeGroup(group: Candidate[]): Candidate {
  // A row with its original ticker beats a corrected one (the correction "merges into" it);
  // otherwise the later row wins (HPQ: keep the later row's price).
  const ranked = [...group].sort((a, b) => Number(a.tickerCorrected) - Number(b.tickerCorrected) || b.row.index - a.row.index);
  const survivor = ranked[0]!;
  const d = survivor.row.draft!;
  for (const other of ranked.slice(1)) {
    const o = other.row.draft!;
    if (d.name === d.ticker && o.name !== o.ticker) d.name = o.name;
    d.industry ??= o.industry;
    d.referenceNo ??= o.referenceNo;
    if (survivor.row.price === null) survivor.row.price = other.row.price;
    if (survivor.given === 'US' && other.given !== 'US') survivor.given = other.given;
    other.row.status = 'merged';
    other.row.reason = 'merged';
    other.row.mergedInto = survivor.row.index;
    other.row.draft = undefined;
    survivor.row.mergedFrom.push(other.row.index);
    survivor.row.corrections.push({ kind: 'merged', from: String(other.row.line), to: String(survivor.row.line), source: 'rule' });
  }
  return survivor;
}

function resolveUs(c: Candidate, master: MasterFile | null, choices: SecuritiesChoices): void {
  const row = c.row;
  const d = row.draft!;
  const givenLabel = c.given === 'US' ? clean(row.file.exchange) : c.given;
  const entry = lookupMaster(master, d.ticker);
  const set = (exchange: MasterExchange, source: Correction['source']) => {
    if (exchange !== c.given) row.corrections.push({ kind: 'exchange', from: givenLabel, to: exchange, source });
    d.exchange = exchange;
  };
  if (entry) {
    set(entry.exchange, 'master');
    row.verified = true;
    if (d.name === d.ticker && entry.name) {
      row.corrections.push({ kind: 'name', from: d.name, to: entry.name, source: 'master' });
      d.name = entry.name;
    }
    return;
  }
  if (master) row.warnings.push('notInMaster');
  const known = master ? undefined : KNOWN_US_EXCHANGES[d.ticker];
  const chosen = choices.exchange?.[row.index];
  if (chosen) set(chosen, 'owner');
  else if (known) set(known, 'known');
  else if (c.given !== 'US') {
    d.exchange = c.given;
    if (!master) row.warnings.push('notVerified');
  } else {
    row.status = 'needsChoice';
    row.reason = 'exchangeUnknown';
  }
}

function changedFields(d: SecurityDraftValues, price: number | null, s: ExistingSecurity): UpdateField[] {
  const out: UpdateField[] = [];
  if (price !== null && (s.currentPrice === null || Math.abs(s.currentPrice - price) > 1e-9)) out.push('price');
  if ((d.industry ?? null) !== (s.industry ?? null) && d.industry !== null) out.push('industry');
  if ((d.referenceNo ?? null) !== (s.referenceNo ?? null) && d.referenceNo !== null) out.push('referenceNo');
  // Fills in a missing symbol only; one the owner set is never replaced.
  if (d.quoteSymbol && !s.quoteSymbol && !s.isCustom) out.push('quoteSymbol');
  if (d.name !== s.name && d.name !== d.ticker) out.push('name');
  if (d.securityType !== s.securityType) out.push('securityType');
  return out;
}

/**
 * Builds the preview of a securities file. Pure: call again whenever the owner makes a choice.
 * `master` null = the master list could not be read; exchanges then stay as given ("not verified").
 */
export function planSecurities(
  text: string,
  {
    fileName = '',
    master = null,
    existing = [],
    choices = {},
  }: { fileName?: string; master?: MasterFile | null; existing?: readonly ExistingSecurity[]; choices?: SecuritiesChoices } = {},
): SecuritiesPlan {
  const table = readTable(text, SECURITIES_HEADERS);
  const missing = table.missing.filter((m) => REQUIRED.includes(m));
  const rows: SecurityPlanRow[] = [];
  const groups = new Map<string, Candidate[]>();

  if (missing.length === 0) {
    table.rows.forEach((r, index) => {
      const read = readRow(index, r.line, r.values);
      if ('group' in read) {
        rows.push(read.row);
        const list = groups.get(read.group) ?? [];
        list.push(read);
        groups.set(read.group, list);
      } else rows.push(read);
    });
  }

  const byKey = new Map(existing.map((s) => [`${s.ticker}|${s.exchange}`, s]));
  const tickersInDb = new Map<string, ExistingSecurity[]>();
  for (const s of existing) tickersInDb.set(s.ticker.toUpperCase(), [...(tickersInDb.get(s.ticker.toUpperCase()) ?? []), s]);

  for (const group of groups.values()) {
    const c = group.length > 1 ? mergeGroup(group) : group[0]!;
    if (c.group.startsWith('US|')) resolveUs(c, master, choices);
    const row = c.row;
    if (row.status === 'needsChoice') continue;
    const d = row.draft!;
    if (d.exchange !== 'TASE' && d.exchange !== 'OTHER') d.quoteSymbol = d.ticker;
    const match = byKey.get(`${d.ticker}|${d.exchange}`);
    if (match) {
      row.existingId = match.id;
      // The file's TASE prices are shekels; a security stored in agorot gets the price × 100.
      if (match.currency === 'ILA' && d.currency === 'ILS') {
        if (row.price !== null) row.price = store6(dec(row.price).times(100));
        d.currency = 'ILA';
        row.corrections.push({ kind: 'unit', from: 'ILS', to: 'ILA', source: 'rule' });
      }
      // An automatically priced security keeps its (fresher) quote unless the owner ticks it.
      row.priceByDefault = match.priceSource !== 'AUTO' || !match.quoteSymbol;
      row.changes = changedFields(d, row.price, match);
      row.status = row.changes.length ? 'update' : 'unchanged';
    } else {
      row.status = 'new';
      if (tickersInDb.get(d.ticker.toUpperCase())?.some((s) => s.exchange !== d.exchange)) row.warnings.push('sameTickerOtherExchange');
    }
    row.defaultSelected = row.status === 'new' || row.status === 'update';
  }

  const counts = { read: table.rows.length, new: 0, update: 0, unchanged: 0, merged: 0, excluded: 0, error: 0, needsChoice: 0 };
  for (const r of rows) counts[r.status]++;
  return { kind: 'securities', fileName, missingColumns: missing.map((m) => SECURITIES_HEADERS[m][0]), masterAvailable: Boolean(master), rows, counts };
}
