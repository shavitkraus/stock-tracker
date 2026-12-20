// Broker statements: the plan of an import, and the reading of an Interactive Brokers "Transaction
// History" (CSV) — SPEC_ADDENDUM §M. Meitav's report is read by meitav.ts (§P) into the same rows.
// The rows are saved by commitBrokerPlan (commit.ts).
//
// The Interactive Brokers file: sections named in the first cell (Statement, Summary, Transaction History), newest
// row first, dates without times. Trade prices are in the trade's currency; Gross, Commission and
// Net are in the account's base currency. A deposit is therefore always shown in the base currency,
// even when shekels were deposited: see inferDeposits.
import { addDays, isValidDate } from '../../domain/dates';
import { isProbableDuplicate } from '../../domain/duplicates';
import { findIntegrityViolations } from '../../domain/holdings';
import { dec, store6, storeMoney, toMoney, ZERO, type Decimal } from '../../domain/money';
import type { Currency, QuoteUnit, Security, Tx, TxType } from '../../domain/types';
import type { TxRecord } from '../../db/repositories/rows';
import { parseCsv, parseNumberCell, rowHashes } from './csv';
import { readMeitavRow } from './meitav';

const SECTION = 'Transaction History';
const COLUMNS = {
  date: 'Date',
  account: 'Account',
  description: 'Description',
  type: 'Transaction Type',
  symbol: 'Symbol',
  quantity: 'Quantity',
  price: 'Price',
  currency: 'Price Currency',
  gross: 'Gross Amount',
  commission: 'Commission',
  net: 'Net Amount',
} as const;
export type BrokerCol = keyof typeof COLUMNS;
export const BROKER_COLUMNS = Object.keys(COLUMNS) as BrokerCol[];

export interface BrokerFileRow {
  /** 0-based index in file order (newest first). */
  index: number;
  line: number;
  file: Record<BrokerCol, string>;
  hash: string;
}

export type BrokerFormat = 'ibkr' | 'meitav' | 'mizrahi';

export interface BrokerFile {
  format: BrokerFormat;
  fileName: string;
  /** Why the file cannot be used: notBrokerFile, missingColumns, unsupportedBase, severalAccounts. */
  problem?: 'notBrokerFile' | 'missingColumns' | 'unsupportedBase' | 'severalAccounts';
  missingColumns: string[];
  period: string | null;
  baseCurrency: string | null;
  startingCash: number | null;
  endingCash: number | null;
  /** The account as the broker writes it (masked), e.g. U***12345. */
  account: string | null;
  rows: BrokerFileRow[];
  /** Held before the file began, by the symbol in the file; only Mizrahi's report tells (§R). */
  heldBefore?: Record<string, number>;
}

export async function parseBrokerFile(text: string, fileName = ''): Promise<BrokerFile> {
  const records = parseCsv(text);
  const value = (section: string, field: string) =>
    records.find((r) => r.cells[0] === section && r.cells[1] === 'Data' && r.cells[2]?.trim() === field)?.cells[3]?.trim() ?? null;
  const out: BrokerFile = {
    format: 'ibkr',
    fileName,
    missingColumns: [],
    period: value('Statement', 'Period'),
    baseCurrency: value('Summary', 'Base Currency'),
    startingCash: parseNumberCell(value('Summary', 'Starting Cash') ?? '') ?? null,
    endingCash: parseNumberCell(value('Summary', 'Ending Cash') ?? '') ?? null,
    account: null,
    rows: [],
  };
  const header = records.find((r) => r.cells[0] === SECTION && r.cells[1] === 'Header');
  if (!header) return { ...out, problem: 'notBrokerFile' };
  const names = header.cells.map((c) => c.trim());
  const at = Object.fromEntries(BROKER_COLUMNS.map((c) => [c, names.indexOf(COLUMNS[c])])) as Record<BrokerCol, number>;
  out.missingColumns = BROKER_COLUMNS.filter((c) => at[c] < 0).map((c) => COLUMNS[c]);
  if (out.missingColumns.length) return { ...out, problem: 'missingColumns' };

  const data = records.filter((r) => r.cells[0] === SECTION && r.cells[1] === 'Data');
  const hashes = await rowHashes(data.map((r) => r.raw));
  out.rows = data.map((r, index) => {
    const file = {} as Record<BrokerCol, string>;
    // "-" is the broker's empty cell.
    for (const c of BROKER_COLUMNS) file[c] = (r.cells[at[c]] ?? '').trim().replace(/^-$/, '');
    return { index, line: r.line, file, hash: hashes[index]! };
  });
  const accounts = [...new Set(out.rows.map((r) => r.file.account).filter(Boolean))];
  out.account = accounts[0] ?? null;
  if (accounts.length > 1) return { ...out, problem: 'severalAccounts' };
  if (out.baseCurrency !== 'USD') return { ...out, problem: 'unsupportedBase' };
  return out;
}

/** Values of a transaction to save. One file row gives one, or two for a conversion with a commission. */
export interface BrokerTx {
  tradeDate: string;
  type: TxType;
  securityId: number | null;
  quantity: number | null;
  price: number | null;
  currency: Currency | null;
  commission: number;
  amount: number | null;
  fxFromCurrency: Currency | null;
  fxFromAmount: number | null;
  fxToAmount: number | null;
  fxRateIlsPerUsd: number | null;
  isOpening: boolean;
  isShort: boolean;
  notes: string | null;
  sourceHash: string | null;
}

/**
 * ready — saved; error — cannot be saved, goes to the error file; duplicate — already in the
 * system; excluded — not a movement (valuation adjustment); skipped — unticked or ignored by the owner.
 */
export type BrokerRowStatus = 'ready' | 'error' | 'duplicate' | 'excluded' | 'skipped';

export interface BrokerPlanRow extends BrokerFileRow {
  /** Order the rows are saved in. */
  seq: number;
  status: BrokerRowStatus;
  /** Reason code (namespace import:reason). */
  reason?: string;
  warnings: string[];
  securityId: number | null;
  /** Existing transactions the row matches (probable duplicate). */
  duplicateOf?: number;
  /** Quantity held before a sale that has no holding behind it. */
  available?: number;
  selectable: boolean;
  selected: boolean;
  txs: BrokerTx[];
}

/** A security sold beyond what is held: a short sale, or shares whose arrival is not recorded. */
export interface BrokerShortfall {
  securityId: number;
  shortfall: number;
  firstDate: string;
  /** Average price of the sales beyond the holding, in the security's quote unit. */
  salePrice: number;
  /** The file itself shows this quantity was held before it began; `firstDate` and `salePrice` are then those of its first trade. */
  heldBefore: boolean;
  /** Some sale exceeds the holding, so it may be a short sale. */
  oversold: boolean;
  /** What the owner chose; manual = the sales go to the error file. */
  handling: 'manual' | 'short' | 'transfer';
  /** Purchase price of the transferred shares; null = not a valid price yet. */
  transferPrice: number | null;
}

/** Purchase price suggested for shares transferred in without one: 10 % under the sale (owner, 2026-12-16). */
export const suggestedTransferPrice = (salePrice: number): number => store6(dec(salePrice).times('0.9'));

/** Date of an assumed purchase, when the owner chooses one instead of a short sale (owner, 2026-12-20). */
export const ASSUMED_PURCHASE_DATE = '2000-01-01';

/** A security the file names by number, and what the owner linked it to. */
export interface BrokerLink {
  symbol: string;
  name: string;
  securityId: number;
}

export interface BrokerPlan {
  fileName: string;
  accountId: number;
  accountName: string;
  brokerAccount: string | null;
  format: BrokerFormat;
  rows: BrokerPlanRow[];
  shortfalls: BrokerShortfall[];
  /** Saved before the rows: transferred shares and, when asked, the opening cash. */
  openings: BrokerTx[];
  /** Securities linked by the owner; a negative id is a new security, created by the import. */
  links: BrokerLink[];
  /** Numbers in the file that no security has. */
  unlinked: { symbol: string; name: string }[];
  /** Cash before the file's first row, and whether it is already in the system. */
  openingCash: { amount: number; currency: Currency; date: string; recorded: boolean } | null;
  counts: Record<BrokerRowStatus, number>;
  /** Cash the file's rows add up to, against the file's own ending cash. Null when it has none. */
  cashCheck: { expected: number; computed: number; ok: boolean; currency: Currency } | null;
  /** Cash of the rows left out on purpose (tax bookkeeping in a Meitav file; normally zero). */
  excludedCash: { ILS: number; USD: number };
  /** Cash the rows to be saved add to the account. */
  cashChange: { ILS: number; USD: number };
}

export interface BrokerChoices {
  include?: Record<number, boolean>;
  /** Per security sold beyond the holding: short sales, or shares transferred in at this purchase price. */
  beyond?: Record<number, { kind: 'manual' } | { kind: 'short' } | { kind: 'transfer'; price: number | null; note?: string }>;
  /**
   * What happens unless `beyond` says otherwise: a sale without a purchase behind it is marked short,
   * for the owner to look into; shares the file only shows as held get an assumed purchase, with this note.
   */
  defaults?: { heldNote: string };
  /** Security numbers of the file → security id, or 'new' to create one. */
  links?: BrokerLinks;
  /** Record the cash held before the file as a deposit, with this note. */
  openingCash?: { note: string };
  /** Hashes of rows the owner ignores (see compareBroker.ts): never loaded, never reported as errors. */
  ignored?: ReadonlySet<string>;
}

export type BrokerLinks = Record<string, number | 'new'>;
export type BrokerSecurity = Security & { referenceNo?: string | null };

export interface BrokerPlanContext {
  account: { id: number; name: string };
  securities: readonly BrokerSecurity[];
  transactions: readonly TxRecord[];
}

const CASH_LABELS: Record<string, TxType> = {
  deposit: 'DEPOSIT',
  withdrawal: 'WITHDRAWAL',
  dividend: 'DIVIDEND',
  'payment in lieu': 'DIVIDEND',
  'foreign tax withholding': 'TAX',
  'other fee': 'FEE',
  'debit interest': 'FEE',
};
const INFLOW: readonly TxType[] = ['DEPOSIT', 'DIVIDEND'];
/** Option symbols: "AAPL  251219C00200000" or "AAPL 19DEC25 200 C". */
const OPTION_SYMBOL = /\d{6}[CP]\d{8}$|\s\d{1,2}[A-Z]{3}\d{2}\s.*\s[CP]$/;
export const tickerKey = (s: string) => s.trim().toUpperCase().replace(/[\s./]+/g, '-');

export const emptyTx = (tradeDate: string, type: TxType, sourceHash: string | null): BrokerTx => ({
  tradeDate,
  type,
  securityId: null,
  quantity: null,
  price: null,
  currency: null,
  commission: 0,
  amount: null,
  fxFromCurrency: null,
  fxFromAmount: null,
  fxToAmount: null,
  fxRateIlsPerUsd: null,
  isOpening: false,
  isShort: false,
  notes: null,
  sourceHash,
});

export function asTx(p: BrokerTx, id: number, accountId: number): Tx {
  return {
    ...p,
    id,
    accountId,
    tradeTime: null,
    otherFee: 0,
    fxToCurrency: p.fxFromCurrency === null ? null : p.fxFromCurrency === 'ILS' ? 'USD' : 'ILS',
    orderExpiryDate: null,
    orderStatus: null,
    tslRefPrice: null,
    tslStepType: null,
    tslStepValue: null,
    orderIsManual: false,
    originOrderId: null,
    resetCashIls: null,
    resetCashUsd: null,
  };
}

const num = (v: string): Decimal | null | undefined => {
  const n = parseNumberCell(v);
  return n === null || n === undefined ? n : dec(v.replace(/[\s$,]/g, ''));
};

/** Cash effect of a planned transaction per currency. */
function cashOf(x: BrokerTx, unitOf: (securityId: number) => QuoteUnit): { ILS: Decimal; USD: Decimal } {
  const out = { ILS: ZERO, USD: ZERO };
  if (x.type === 'FX_CONVERSION') {
    const to = x.fxFromCurrency === 'ILS' ? 'USD' : 'ILS';
    out[x.fxFromCurrency!] = dec(x.fxFromAmount).neg();
    out[to] = dec(x.fxToAmount);
  } else if (x.type === 'BUY' || x.type === 'SELL') {
    const value = toMoney(dec(x.quantity).times(dec(x.price)), unitOf(x.securityId!));
    out[x.currency!] = x.isOpening ? ZERO : x.type === 'BUY' ? value.plus(x.commission).neg() : value.minus(x.commission);
  } else out[x.currency!] = INFLOW.includes(x.type) ? dec(x.amount) : dec(x.amount).neg();
  return out;
}
const unitsOf = (securities: readonly Security[]) => {
  const units = new Map(securities.map((s) => [s.id, s.currency]));
  return (id: number): QuoteUnit => units.get(id) ?? 'USD';
};

/** The securities with the owner's links applied: the number as reference, and a stand-in for each new one. */
export function withLinks(securities: readonly BrokerSecurity[], parsed: BrokerFile, links: BrokerLinks = {}): BrokerSecurity[] {
  const out = [...securities];
  for (const [symbol, target] of Object.entries(links)) {
    const name = parsed.rows.find((r) => r.file.symbol === symbol)?.file.description;
    if (name === undefined || !/^\d+$/.test(symbol)) continue;
    if (target === 'new') {
      out.push({ id: -Number(symbol), name, ticker: symbol, exchange: 'TASE', isCustom: false, quoteSymbol: null, currency: 'ILS', currentPrice: null, referenceNo: symbol });
      continue;
    }
    const i = out.findIndex((s) => s.id === target);
    if (i >= 0) out[i] = { ...out[i]!, referenceNo: symbol };
  }
  return out;
}

/** The file's rows as transactions, oldest first, before they are compared with the system. */
export function readBrokerRows(parsed: BrokerFile, securities: readonly BrokerSecurity[]): BrokerPlanRow[] {
  const bySymbol = new Map<string, Security[]>();
  for (const s of securities) {
    if (s.currency !== 'USD') continue;
    const k = tickerKey(s.ticker);
    bySymbol.set(k, [...(bySymbol.get(k) ?? []), s]);
  }

  // Oldest first: the file is newest first, and has no times within a day.
  const rows: BrokerPlanRow[] = [...parsed.rows]
    .reverse()
    .map((r) => ({ ...r, seq: 0, status: 'ready' as BrokerRowStatus, warnings: [], securityId: null, selectable: false, selected: true, txs: [] }))
    .map((r) => (parsed.format === 'ibkr' ? readRow(r) : readMeitavRow(r, securities)))
    .sort((a, b) => a.file.date.localeCompare(b.file.date));

  if (parsed.format === 'ibkr') inferDeposits(rows);
  return rows;

  function readRow(row: BrokerPlanRow): BrokerPlanRow {
    const f = row.file;
    const fail = (reason: string, status: BrokerRowStatus = 'error') => Object.assign(row, { status, reason, txs: [] });
    if (!isValidDate(f.date)) return fail('badDate');
    const label = f.type.toLowerCase();
    const [quantity, price, gross, commission, net] = [f.quantity, f.price, f.gross, f.commission, f.net].map(num);
    if ([quantity, price, gross, commission, net].includes(undefined)) return fail('badNumber');
    if (label === 'adjustment' && /^FX Translations/i.test(f.description)) return fail('fxTranslation', 'excluded');
    // The broker writes a commission as a negative amount; a positive one is a rebate.
    const fee = dec(commission ?? 0).neg();

    if (label === 'buy' || label === 'sell') {
      if (OPTION_SYMBOL.test(f.symbol)) return fail('brokerOption');
      if (f.currency !== 'USD') return fail('brokerCurrency');
      const found = bySymbol.get(tickerKey(f.symbol)) ?? [];
      if (found.length !== 1) return fail(found.length ? 'ambiguousSecurity' : 'unknownSecurityBroker');
      const sell = label === 'sell';
      const qty = dec(quantity ?? 0).times(sell ? -1 : 1);
      if (!qty.gt(0)) return fail('badQuantity');
      if (!price || !price.gt(0)) return fail('badPrice');
      if (fee.lt(0)) return fail('commissionRebate');
      // quantity × price must give the file's own amount; otherwise something else is in the row.
      const value = qty.times(price);
      if (gross == null || gross.abs().minus(value).abs().gt(value.times('0.001').plus('0.05'))) return fail('amountMismatch');
      row.securityId = found[0]!.id;
      row.txs = [
        { ...emptyTx(f.date, sell ? 'SELL' : 'BUY', row.hash), securityId: found[0]!.id, quantity: store6(qty), price: store6(price), currency: 'USD', commission: storeMoney(fee) },
      ];
      return row;
    }

    if (label === 'forex trade component') {
      const pair = /^(USD|ILS)\.(USD|ILS)$/.exec(f.symbol);
      if (!pair || pair[1] === pair[2] || f.currency !== pair[2]) return fail('brokerCurrency');
      if (!quantity || quantity.isZero() || !price || !price.gt(0)) return fail('badQuantity');
      if (fee.lt(0)) return fail('commissionRebate');
      const bought = quantity.gt(0);
      // Quantity is in the first currency of the pair, price is the second per one of the first.
      const first = quantity.abs();
      const second = first.times(price);
      const from = (bought ? pair[2] : pair[1]) as Currency;
      const [fromExact, toExact] = bought ? [second, first] : [first, second];
      const rate = pair[1] === 'USD' ? price : dec(1).div(price);
      const fromAmount = storeMoney(fromExact);
      if (!(fromAmount > 0) || !(storeMoney(toExact) > 0)) return fail('badAmount');
      // Prefer the amount the typed rate gives, so the service keeps the broker's rate (§8.5).
      const viaRate = storeMoney(from === 'ILS' ? dec(fromAmount).div(store6(rate)) : dec(fromAmount).times(store6(rate)));
      const toAmount = dec(viaRate).minus(toExact).abs().lte('0.01') ? viaRate : storeMoney(toExact);
      row.txs = [{ ...emptyTx(f.date, 'FX_CONVERSION', row.hash), fxFromCurrency: from, fxFromAmount: fromAmount, fxToAmount: toAmount, fxRateIlsPerUsd: store6(rate) }];
      // Conversions carry no commission in the system: it becomes a fee of its own.
      if (storeMoney(fee) > 0) {
        row.txs.push({ ...emptyTx(f.date, 'FEE', `${row.hash}:fee`), currency: 'USD', amount: storeMoney(fee), notes: `IBKR: commission ${f.symbol}` });
      }
      return row;
    }

    const type = CASH_LABELS[label];
    if (!type) return fail('brokerType');
    const signed = net ?? gross ?? ZERO;
    const amount = INFLOW.includes(type) ? signed : signed.neg();
    // The opposite sign is a reversal of an earlier row, not a new one.
    if (!(storeMoney(amount) > 0)) return fail(amount.lt(0) ? 'reversal' : 'badAmount');
    const tx = { ...emptyTx(f.date, type, row.hash), currency: 'USD' as Currency, amount: storeMoney(amount), notes: `IBKR: ${f.description}` };
    if (type === 'DIVIDEND') {
      const found = bySymbol.get(tickerKey(f.symbol)) ?? [];
      if (found.length === 1) tx.securityId = row.securityId = found[0]!.id;
    }
    row.txs = [tx];
    return row;
  }
}

export function planBroker(parsed: BrokerFile, ctx: BrokerPlanContext, choices: BrokerChoices = {}): BrokerPlan {
  const accountId = ctx.account.id;
  const securities = withLinks(ctx.securities, parsed, choices.links);
  const unitOf = unitsOf(securities);
  const rows = readBrokerRows(parsed, securities);
  const cashCheck = checkCash(parsed, rows, unitOf);
  const unlinked = [...new Map(rows.filter((r) => r.reason === 'unknownNumber').map((r) => [r.file.symbol, { symbol: r.file.symbol, name: r.file.description }])).values()];
  markDuplicates(rows, ctx, accountId);
  for (const r of rows) {
    if (choices.ignored?.has(r.hash) && r.status !== 'excluded' && r.reason !== 'alreadyImported') Object.assign(r, { status: 'skipped', reason: 'ignored', selectable: false });
  }
  const choice = (r: BrokerPlanRow) => choices.include?.[r.index];
  for (const r of rows) {
    // A probable duplicate may be ticked; a ready row may be unticked.
    if (r.status === 'duplicate' && r.selectable) r.selected = choice(r) ?? false;
    else if (r.status === 'ready') {
      r.selectable = true;
      r.selected = choice(r) ?? true;
    } else r.selected = false;
    if (r.status === 'ready' && !r.selected) Object.assign(r, { status: 'skipped', reason: 'unticked' });
    if (r.status === 'duplicate' && r.selected) Object.assign(r, { status: 'ready', reason: undefined, warnings: [...r.warnings, 'probableDuplicate'] });
  }

  // Within a day: cash, then buys, then sales. The file does not say which came first, and this
  // order never shows a sale before the purchase it needs.
  const rank = (r: BrokerPlanRow) => (r.txs[0]?.type === 'SELL' ? 2 : r.txs[0]?.type === 'BUY' ? 1 : 0);
  rows.sort((a, b) => a.file.date.localeCompare(b.file.date) || rank(a) - rank(b));
  rows.forEach((r, i) => (r.seq = i));

  const before = rows.length ? addDays(rows[0]!.file.date, -1) : '';
  const { shortfalls, openings } = checkHoldings(rows, ctx, accountId, choices, before, (id) => (unitOf(id) === 'USD' ? 'USD' : 'ILS'), parsed.heldBefore ?? {});
  let openingCash: BrokerPlan['openingCash'] = null;
  if (parsed.startingCash && rows.length) {
    const currency: Currency = parsed.format === 'meitav' ? 'ILS' : 'USD';
    const hash = `${parsed.rows[parsed.rows.length - 1]!.hash}:opening-cash`;
    const recorded = ctx.transactions.some((t) => t.accountId === accountId && t.sourceHash === hash);
    openingCash = { amount: parsed.startingCash, currency, date: before, recorded };
    if (choices.openingCash && !recorded) {
      const type = parsed.startingCash > 0 ? 'DEPOSIT' : 'WITHDRAWAL';
      openings.unshift({ ...emptyTx(before, type, hash), currency, amount: Math.abs(parsed.startingCash), notes: choices.openingCash.note });
    }
  }

  const counts: Record<BrokerRowStatus, number> = { ready: 0, error: 0, duplicate: 0, excluded: 0, skipped: 0 };
  for (const r of rows) counts[r.status]++;
  const change = { ILS: ZERO, USD: ZERO };
  for (const x of [...openings, ...rows.flatMap((r) => (r.status === 'ready' ? r.txs : []))]) {
    const c = cashOf(x, unitOf);
    change.ILS = change.ILS.plus(c.ILS);
    change.USD = change.USD.plus(c.USD);
  }
  const excluded = { ILS: ZERO, USD: ZERO };
  if (parsed.format !== 'ibkr') {
    for (const r of rows) if (r.status === 'excluded') excluded[r.file.currency as Currency] = excluded[r.file.currency as Currency].plus(num(r.file.net) ?? ZERO);
  }
  return {
    fileName: parsed.fileName,
    accountId,
    accountName: ctx.account.name,
    brokerAccount: parsed.account,
    format: parsed.format,
    rows,
    shortfalls,
    openings,
    links: Object.entries(choices.links ?? {}).flatMap(([symbol, target]) => {
      const name = parsed.rows.find((r) => r.file.symbol === symbol)?.file.description;
      return name === undefined ? [] : [{ symbol, name, securityId: target === 'new' ? -Number(symbol) : target }];
    }),
    unlinked,
    openingCash,
    counts,
    cashCheck,
    excludedCash: { ILS: storeMoney(excluded.ILS), USD: storeMoney(excluded.USD) },
    cashChange: { ILS: storeMoney(change.ILS), USD: storeMoney(change.USD) },
  };
}

/**
 * The file shows a shekel deposit in dollars. When the shekels converted after a deposit (and
 * before the next one) are worth that deposit within 2 %, the deposit was those shekels. When
 * shekels were converted and no deposit matches, the deposit before them cannot be told: error.
 */
function inferDeposits(rows: BrokerPlanRow[]): void {
  const deposits = rows.filter((r) => r.status === 'ready' && r.txs[0]?.type === 'DEPOSIT');
  deposits.forEach((d, i) => {
    const until = deposits[i + 1]?.file.date ?? '9999-12-31';
    let shekels = ZERO;
    let dollars = ZERO;
    for (const r of rows) {
      const x = r.txs[0];
      if (r.status !== 'ready' || x?.type !== 'FX_CONVERSION' || x.fxFromCurrency !== 'ILS') continue;
      if (r.file.date < d.file.date || r.file.date >= until) continue;
      shekels = shekels.plus(dec(x.fxFromAmount));
      dollars = dollars.plus(dec(x.fxToAmount));
    }
    if (shekels.isZero()) return;
    const tx = d.txs[0]!;
    if (dollars.div(dec(tx.amount)).minus(1).abs().lte('0.02')) {
      d.txs = [{ ...tx, currency: 'ILS', amount: storeMoney(shekels) }];
      d.warnings.push('depositInIls');
    } else {
      Object.assign(d, { status: 'error', reason: 'depositCurrency', txs: [] });
    }
  });
}

/** The file's own totals: starting cash plus every movement should give its ending cash. */
function checkCash(parsed: BrokerFile, rows: readonly BrokerPlanRow[], unitOf: (id: number) => QuoteUnit): BrokerPlan['cashCheck'] {
  if (parsed.endingCash === null || parsed.startingCash === null) return null;
  if (parsed.format === 'meitav') {
    // The shekel balance: what is not loaded counts with the file's own amount.
    let total = dec(parsed.startingCash);
    for (const r of rows) {
      if (r.txs.length) for (const x of r.txs) total = total.plus(cashOf(x, unitOf).ILS);
      else if (r.file.currency === 'ILS') total = total.plus(num(r.file.net) ?? ZERO);
    }
    const ok = total.minus(parsed.endingCash).abs().lte(dec('0.01').times(rows.length));
    return { expected: storeMoney(parsed.endingCash), computed: storeMoney(total), ok, currency: 'ILS' };
  }
  let usd = dec(parsed.startingCash);
  let ils = ZERO;
  let rate = ZERO;
  for (const r of rows) {
    if (r.txs.length === 0) {
      if (r.status === 'error') usd = usd.plus(num(r.file.net) ?? ZERO);
      continue;
    }
    for (const x of r.txs) {
      const c = cashOf(x, unitOf);
      usd = usd.plus(c.USD);
      ils = ils.plus(c.ILS);
      if (x.fxRateIlsPerUsd) rate = dec(x.fxRateIlsPerUsd);
    }
  }
  const ilsInUsd = rate.gt(0) ? ils.div(rate) : ZERO;
  const computed = usd.plus(ilsInUsd);
  // Amounts are stored to the cent, so each row may move the total by a cent.
  const tolerance = dec('0.01').times(rows.length).plus(ilsInUsd.abs().times('0.02'));
  return { expected: storeMoney(parsed.endingCash), computed: storeMoney(computed), ok: computed.minus(parsed.endingCash).abs().lte(tolerance), currency: 'USD' };
}

/**
 * Already imported (same file row), or probably entered already (§8.8). An existing transaction
 * answers for one row only, so two equal trades are not both dropped because of one. Several
 * executions of one order also match a single transaction with their total quantity.
 */
function markDuplicates(rows: BrokerPlanRow[], ctx: BrokerPlanContext, accountId: number): void {
  // Only this account's: two accounts may hold equal rows, and Meitav's rows do not name the account.
  const stored = new Set(ctx.transactions.filter((t) => t.accountId === accountId).map((t) => t.sourceHash).filter(Boolean));
  const fileHashes = new Set(rows.map((r) => r.hash));
  for (const r of rows) {
    if (stored.has(r.hash)) Object.assign(r, { status: 'duplicate', reason: 'alreadyImported' });
  }
  const free = ctx.transactions.filter((t) => t.accountId === accountId && !t.isOpening && !(t.sourceHash && fileHashes.has(t.sourceHash)));
  const take = (x: Tx) => {
    const i = free.findIndex((t) => isProbableDuplicate(t, x));
    return i < 0 ? undefined : free.splice(i, 1)[0]!.id;
  };
  const mark = (r: BrokerPlanRow, id: number) => Object.assign(r, { status: 'duplicate', reason: 'probableDuplicate', duplicateOf: id, selectable: true });
  for (const r of rows) {
    if (r.status !== 'ready') continue;
    const id = take(asTx(r.txs[0]!, 0, accountId));
    if (id !== undefined) mark(r, id);
  }
  const orders = new Map<string, BrokerPlanRow[]>();
  for (const r of rows) {
    const x = r.txs[0];
    if (r.status !== 'ready' || (x?.type !== 'BUY' && x?.type !== 'SELL')) continue;
    const key = `${x.tradeDate}|${x.type}|${x.securityId}`;
    orders.set(key, [...(orders.get(key) ?? []), r]);
  }
  for (const group of orders.values()) {
    if (group.length < 2) continue;
    const total = group.reduce((sum, r) => sum.plus(dec(r.txs[0]!.quantity)), ZERO);
    const id = take(asTx({ ...group[0]!.txs[0]!, quantity: store6(total) }, 0, accountId));
    if (id !== undefined) for (const r of group) mark(r, id);
  }
}

/**
 * Sales without the holding behind them go to the error file, unless the owner says they are short
 * sales, or chooses an assumed purchase (an opening position dated ASSUMED_PURCHASE_DATE,
 * without a cash effect). `before` is the day before the file began.
 */
function checkHoldings(
  rows: BrokerPlanRow[],
  ctx: BrokerPlanContext,
  accountId: number,
  choices: BrokerChoices,
  before: string,
  currencyOf: (securityId: number) => Currency,
  heldBefore: Record<string, number>,
) {
  const shortfalls: BrokerShortfall[] = [];
  const openings: BrokerTx[] = [];
  const trades = rows.filter((r) => r.status === 'ready' && r.securityId !== null && (r.txs[0]!.type === 'BUY' || r.txs[0]!.type === 'SELL'));
  const NEW = 1_000_000_000;
  for (const securityId of new Set(trades.filter((r) => r.txs[0]!.type === 'SELL' || heldBefore[r.file.symbol]).map((r) => r.securityId!))) {
    const existing: Tx[] = ctx.transactions.filter((t) => t.accountId === accountId && t.securityId === securityId);
    const mine = trades.filter((r) => r.securityId === securityId);
    const toTx = (r: BrokerPlanRow) => asTx(r.txs[0]!, NEW + r.seq, accountId);
    const all = [...existing, ...mine.map(toTx)];
    // What the file says was held before it began, less what the system already holds at that time.
    let unrecorded = dec(heldBefore[mine[0]!.file.symbol] ?? 0);
    if (unrecorded.gt(0)) {
      for (const t of existing) if (t.tradeDate <= before) unrecorded = unrecorded.minus(dec(t.quantity).times(t.type === 'BUY' ? 1 : t.type === 'SELL' ? -1 : 0));
    }
    if (findIntegrityViolations(all).length === 0 && !unrecorded.gt(0)) continue;

    // How much is missing at the worst point.
    let missing = ZERO;
    for (let guard = 0; guard < 1000; guard++) {
      const v = findIntegrityViolations(missing.isZero() ? all : [openingTx('0001-01-01', missing), ...all])[0];
      if (!v) break;
      missing = missing.minus(v.quantityAfter);
    }
    const fromFile = unrecorded.gt(0) && unrecorded.gte(missing);
    if (fromFile) missing = unrecorded;
    const sells = mine.filter((r) => r.txs[0]!.type === 'SELL');
    // Purchases stay; each sale is kept as it is only if it fits what is held with those kept before it.
    let kept = [...existing, ...mine.filter((r) => r.txs[0]!.type === 'BUY').map(toTx)];
    const beyond: BrokerPlanRow[] = [];
    for (const r of sells) {
      if (findIntegrityViolations([...kept, toTx(r)]).length > 0) beyond.push(r);
      else kept = [...kept, toTx(r)];
    }
    const sold = beyond.reduce((sum, r) => sum.plus(dec(r.txs[0]!.quantity)), ZERO);
    const value = beyond.reduce((sum, r) => sum.plus(dec(r.txs[0]!.quantity).times(dec(r.txs[0]!.price))), ZERO);
    const salePrice = sold.isZero() ? mine[0]!.txs[0]!.price! : store6(value.div(sold));
    const oversold = beyond.length > 0;
    let byDefault: NonNullable<BrokerChoices['beyond']>[number] | undefined;
    if (choices.defaults) {
      if (oversold) byDefault = { kind: 'short' };
      // Where the system already has trades, a difference is the owner's to settle.
      else if (existing.length === 0) byDefault = { kind: 'transfer', price: suggestedTransferPrice(salePrice), note: choices.defaults.heldNote };
    }
    const chosen = choices.beyond?.[securityId] ?? byDefault;
    const transferPrice = chosen?.kind === 'transfer' && chosen.price !== null && chosen.price > 0 ? store6(chosen.price) : null;
    shortfalls.push({
      securityId,
      shortfall: missing.toNumber(),
      firstDate: (beyond[0] ?? mine[0]!).file.date,
      salePrice,
      heldBefore: fromFile,
      oversold,
      handling: chosen?.kind ?? 'manual',
      transferPrice,
    });
    if (chosen?.kind === 'transfer' && transferPrice !== null) {
      openings.push({
        ...emptyTx(ASSUMED_PURCHASE_DATE, 'BUY', null), securityId, quantity: store6(missing), price: transferPrice, currency: currencyOf(securityId), isOpening: true, notes: chosen.note ?? null,
      });
      continue;
    }

    const short = chosen?.kind === 'short';
    kept = [...existing, ...mine.filter((r) => r.txs[0]!.type === 'BUY').map(toTx)];
    for (const r of sells) {
      if (findIntegrityViolations([...kept, toTx(r)]).length > 0) {
        if (!short) {
          let held = ZERO;
          for (const t of kept) if (t.tradeDate <= r.file.date) held = held.plus(dec(t.quantity).times(t.type === 'BUY' ? 1 : t.type === 'SELL' ? -1 : 0));
          Object.assign(r, { status: 'error', reason: 'noHolding', available: Math.max(0, held.toNumber()), selectable: false, selected: false });
          continue;
        }
        r.txs = [{ ...r.txs[0]!, isShort: true }];
        r.warnings.push('shortSale');
      }
      kept = [...kept, toTx(r)];
    }

    function openingTx(date: string, quantity: Decimal): Tx {
      return asTx({ ...emptyTx(date, 'BUY', null), securityId, quantity: quantity.toNumber(), price: 1, currency: 'USD', isOpening: true }, 0, accountId);
    }
  }
  return { shortfalls, openings };
}
