// Meitav transactions report (Excel) — SPEC_ADDENDUM §P. Purchases, sales, deposits, withdrawals,
// taxes, fees and interest are loaded; a dollar purchase is loaded as the currency conversion it is.
//
// The file: one header row, newest row first, dates without times. Israeli prices are in agorot
// and securities are named by their TASE number; foreign ones by ticker, in dollars. Shekel rows
// carry the running shekel balance, so the whole file can be checked against itself.
import { isValidDate } from '../../domain/dates';
import { dec, store6, storeMoney, ZERO, type Decimal } from '../../domain/money';
import type { Currency, QuoteUnit } from '../../domain/types';
import { emptyTx, tickerKey, type BrokerFile, type BrokerFileRow, type BrokerPlanRow, type BrokerRowStatus, type BrokerSecurity } from './brokerCsv';
import { rowHashes } from './csv';

export type SheetCell = string | number | boolean | Date | null | undefined;

const COLUMNS = {
  date: 'תאריך',
  type: 'סוג פעולה',
  name: 'שם נייר',
  symbol: "מס' נייר / סימבול",
  quantity: 'כמות',
  price: 'שער ביצוע',
  currency: 'מטבע',
  commission: 'עמלת פעולה',
  otherFee: 'עמלות נלוות',
  foreign: 'תמורה במט"ח',
  shekels: 'תמורה בשקלים',
  balance: 'יתרה שקלית',
} as const;
type Col = keyof typeof COLUMNS;
const COLS = Object.keys(COLUMNS) as Col[];

/** Tax entries. Meitav "buys" a tax asset when tax is paid and "sells" it when tax is credited; its
 *  "deposits" and "withdrawals" are bookkeeping without money. */
const TAX_NUMBERS = new Set(['9992983', '9992985']);
/** The dollar itself, bought and sold like a security, in agorot per dollar. */
const DOLLAR_NUMBER = '99028';

const text = (v: SheetCell) => (v === null || v === undefined ? '' : String(v).replace(/\s+/g, ' ').trim());
const amountText = (v: SheetCell) => text(v).replace(/^-$/, '');

/** dd/mm/yyyy, a date cell or an Excel serial number → YYYY-MM-DD; anything else stays as written. */
function dateText(v: SheetCell): string {
  if (v instanceof Date) return new Date(v.getTime() - v.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  if (typeof v === 'number') return new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86_400_000).toISOString().slice(0, 10);
  const m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(text(v));
  return m ? `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}` : text(v);
}

const headerAt = (cells: readonly (readonly SheetCell[])[]) => cells.findIndex((r) => r.some((c) => text(c) === COLUMNS.type) && r.some((c) => text(c) === COLUMNS.symbol));
export const isMeitavSheet = (cells: readonly (readonly SheetCell[])[]): boolean => headerAt(cells) >= 0;

export async function parseMeitavSheet(cells: readonly (readonly SheetCell[])[], fileName = ''): Promise<BrokerFile> {
  const out: BrokerFile = {
    format: 'meitav', fileName, missingColumns: [], period: null, baseCurrency: 'ILS', startingCash: null, endingCash: null, account: null, rows: [],
  };
  const top = headerAt(cells);
  if (top < 0) return { ...out, problem: 'notBrokerFile' };
  const names = cells[top]!.map(text);
  const at = Object.fromEntries(COLS.map((c) => [c, names.indexOf(COLUMNS[c])])) as Record<Col, number>;
  out.missingColumns = COLS.filter((c) => at[c] < 0).map((c) => COLUMNS[c]);
  if (out.missingColumns.length) return { ...out, problem: 'missingColumns' };

  const data = cells
    .map((r, i) => ({ line: i + 1, get: (c: Col) => r[at[c]] }))
    .slice(top + 1)
    .filter((r) => text(r.get('date')) !== '');
  // The balance and the tax estimate may be recalculated by a later report, so they are not part of the hash.
  const hashes = await rowHashes(
    data.map((r) => ['meitav', dateText(r.get('date')), ...(['type', 'symbol', 'quantity', 'price', 'currency', 'commission', 'otherFee', 'foreign', 'shekels'] as const).map((c) => text(r.get(c)))].join('|')),
  );
  out.rows = data.map((r, index): BrokerFileRow => {
    const dollars = text(r.get('currency')) === '$';
    const fees = dec(numberOf(r.get('commission')) ?? ZERO).plus(numberOf(r.get('otherFee')) ?? ZERO);
    return {
      index,
      line: r.line,
      hash: hashes[index]!,
      file: {
        date: dateText(r.get('date')),
        account: '',
        description: text(r.get('name')),
        type: text(r.get('type')),
        symbol: text(r.get('symbol')),
        quantity: amountText(r.get('quantity')),
        price: amountText(r.get('price')),
        currency: dollars ? 'USD' : text(r.get('currency')) === '₪' ? 'ILS' : text(r.get('currency')),
        gross: '',
        commission: fees.isZero() ? '' : fees.toString(),
        net: amountText(r.get(dollars ? 'foreign' : 'shekels')),
      },
    };
  });
  const oldest = data[data.length - 1];
  const [first, last] = [numberOf(oldest?.get('balance')), numberOf(data[0]?.get('balance'))];
  const moved = numberOf(oldest?.get('shekels'));
  if (first && last && moved) {
    out.startingCash = storeMoney(first.minus(moved));
    out.endingCash = storeMoney(last);
  }
  return out;
}

/** '' → null, not a number → undefined. */
function numberOf(v: SheetCell): Decimal | null | undefined {
  const s = amountText(v).replace(/,/g, '');
  if (s === '') return null;
  return Number.isFinite(Number(s)) ? dec(s) : undefined;
}

/** Fills one row's transaction, or its status and reason. Mizrahi's rows (§R) are read here too. */
export function readMeitavRow(row: BrokerPlanRow, securities: readonly BrokerSecurity[]): BrokerPlanRow {
  const f = row.file;
  const fail = (reason: string, status: BrokerRowStatus = 'error') => Object.assign(row, { status, reason, txs: [] });
  if (!isValidDate(f.date)) return fail('badDate');
  const [quantity, price, commission, net] = [f.quantity, f.price, f.commission, f.net].map(numberOf);
  if (quantity === undefined || price === undefined || commission === undefined || net === undefined) return fail('badNumber');
  if (f.currency !== 'ILS' && f.currency !== 'USD') return fail('brokerCurrency');
  const cash = net ?? ZERO;
  /** Money paid is a positive charge; money received is a refund, saved as a negative one. */
  const charge = (type: 'TAX' | 'FEE', prefix = '') => {
    row.txs = [{ ...emptyTx(f.date, type, row.hash), currency: f.currency as Currency, amount: storeMoney(cash.neg()), notes: prefix + f.description }];
    return row;
  };
  if (TAX_NUMBERS.has(f.symbol)) return cash.isZero() ? fail('taxEntry', 'excluded') : charge('TAX');
  const buy = /^קני[הת]/.test(f.type);

  if (buy || f.type.startsWith('מכירה')) {
    if (!quantity?.gt(0)) return fail('badQuantity');
    if (!price?.gt(0)) return fail('badPrice');
    // Israeli prices are in agorot.
    const unitPrice = f.currency === 'ILS' ? price.div(100) : price;
    const value = quantity.times(unitPrice);
    const fee = commission ?? ZERO;
    const expected = buy ? value.plus(fee).neg() : value.minus(fee);
    if (cash.minus(expected).abs().gt(value.times('0.001').plus('0.05'))) return fail('amountMismatch');

    if (f.symbol === DOLLAR_NUMBER) {
      const [from, fromAmount, toAmount] = buy ? (['ILS', cash.abs(), quantity] as const) : (['USD', quantity, cash.abs()] as const);
      row.txs = [
        { ...emptyTx(f.date, 'FX_CONVERSION', row.hash), fxFromCurrency: from, fxFromAmount: storeMoney(fromAmount), fxToAmount: storeMoney(toAmount), fxRateIlsPerUsd: store6(unitPrice) },
      ];
      return row;
    }
    const number = /^\d+$/.test(f.symbol);
    const found = securities.filter((s) =>
      number ? s.referenceNo === f.symbol || s.ticker === f.symbol : f.currency === 'USD' && s.currency === 'USD' && tickerKey(s.ticker) === tickerKey(f.symbol),
    );
    if (found.length !== 1) return fail(found.length ? 'ambiguousSecurity' : number ? 'unknownNumber' : 'unknownSecurityBroker');
    const unit: QuoteUnit = found[0]!.currency;
    if ((unit === 'USD') !== (f.currency === 'USD')) return fail('brokerCurrency');
    row.securityId = found[0]!.id;
    row.txs = [
      {
        ...emptyTx(f.date, buy ? 'BUY' : 'SELL', row.hash),
        securityId: found[0]!.id,
        quantity: store6(quantity),
        price: store6(unit === 'ILA' ? price : unitPrice),
        currency: f.currency,
        commission: storeMoney(fee),
      },
    ];
    return row;
  }

  // Cash in and out: transfers from a bank or between the owner's accounts.
  const moneyTransfer = f.type.includes('מזומן') && /^(העברה|הע\/פנמ)/.test(f.type);
  const inOut = f.type === 'הפקדה' || f.type === 'משיכה';
  if (moneyTransfer || inOut) {
    // A deposit or withdrawal without money is a security that moved in or out of the account.
    if (cash.isZero()) return fail(inOut ? 'securityTransfer' : 'badAmount');
    row.txs = [
      { ...emptyTx(f.date, cash.gt(0) ? 'DEPOSIT' : 'WITHDRAWAL', row.hash), currency: f.currency, amount: storeMoney(cash.abs()), notes: `${f.type}: ${f.description}` },
    ];
    return row;
  }
  if (f.type.startsWith('עמלה')) return cash.isZero() ? fail('badAmount') : charge('FEE');
  // The system has no interest type: interest paid is a fee, interest received a credited one.
  if (f.type.startsWith('ריבית')) return cash.isZero() ? fail('notRequested', 'excluded') : charge('FEE', f.description.includes('ריבית') ? '' : 'ריבית: ');
  return fail('brokerType');
}
