// Mizrahi Tefahot securities report ("תנועות בני''ע") — SPEC_ADDENDUM §R. Purchases and sales only:
// the bank leaves deposits, currency conversions, dividends and taxes out of this report.
//
// The file is called .xls but is a UTF-16 HTML page. Newest row first within a security, dates
// dd/mm/yy, sales with a negative quantity. Every security, foreign ones too, is named by the bank's
// number. Israeli prices are in agorot. Each row carries the quantity held after it, which tells what
// was held before the file began.
import { isValidDate } from '../../domain/dates';
import { dec, store6, ZERO } from '../../domain/money';
import type { BrokerFile, BrokerFileRow, BrokerLinks, BrokerSecurity } from './brokerCsv';
import { parseNumberCell, rowHashes } from './csv';

const COLUMNS = {
  date: 'תאריך פעולה',
  number: 'מספר נייר',
  name: 'שם נייר',
  currency: 'קוד מטבע',
  type: 'סוג פעולה',
  quantity: 'כמות',
  price: 'שער פעולה',
  commission: "עמלה/הוצ' סליקה",
  custody: 'דמי שמירה',
  net: 'כספי-נטו',
  held: 'יתרה אחרי פעולה',
  correspondent: 'עמלת קורספונדנט',
} as const;
type Col = keyof typeof COLUMNS;
const COLS = Object.keys(COLUMNS) as Col[];

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', '#39': "'" };
const cellText = (html: string) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&(nbsp|amp|quot|apos|lt|gt|#39);/g, (_, e: string) => ENTITIES[e]!)
    .replace(/\s+/g, ' ')
    .trim();

/** The rows of every table in the page, as text. */
export const htmlRows = (html: string): string[][] =>
  [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => [...r[1]!.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((c) => cellText(c[1]!)));

const headerAt = (rows: readonly string[][]) => rows.findIndex((r) => r.includes(COLUMNS.held) && r.includes(COLUMNS.number));
export const isMizrahiReport = (rows: readonly string[][]): boolean => headerAt(rows) >= 0;

function dateText(v: string): string {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(v);
  return m ? `${m[3]!.length === 2 ? `20${m[3]}` : m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}` : v;
}
/** An empty cell is zero; text that is not a number stays, so the row fails instead of being guessed. */
const plain = (v: string) => v.replace(/,/g, '');
const amount = (v: string) => (typeof parseNumberCell(v) === 'number' ? dec(plain(v)) : ZERO);

export async function parseMizrahiReport(rows: readonly string[][], fileName = ''): Promise<BrokerFile> {
  const out: BrokerFile = {
    format: 'mizrahi', fileName, missingColumns: [], period: null, baseCurrency: 'ILS', startingCash: null, endingCash: null, account: null, rows: [],
  };
  const top = headerAt(rows);
  if (top < 0) return { ...out, problem: 'notBrokerFile' };
  const names = rows[top]!;
  const at = Object.fromEntries(COLS.map((c) => [c, names.indexOf(COLUMNS[c])])) as Record<Col, number>;
  out.missingColumns = COLS.filter((c) => at[c] < 0).map((c) => COLUMNS[c]);
  if (out.missingColumns.length) return { ...out, problem: 'missingColumns' };
  out.account = /\d+-\d+/.exec(rows.slice(0, top).flat().join(' '))?.[0] ?? null;

  const data = rows
    .map((r, i) => ({ line: i + 1, get: (c: Col) => r[at[c]] ?? '' }))
    .slice(top + 1)
    .filter((r) => r.get('date') !== '');
  const hashes = await rowHashes(
    data.map((r) => ['mizrahi', ...(['date', 'type', 'number', 'quantity', 'price', 'currency', 'commission', 'custody', 'correspondent', 'net'] as const).map((c) => r.get(c))].join('|')),
  );
  out.rows = data.map((r, index): BrokerFileRow => {
    const fees = [r.get('commission'), r.get('custody'), r.get('correspondent')];
    const broken = fees.find((f) => parseNumberCell(f) === undefined);
    const fee = fees.reduce((sum, f) => sum.plus(amount(f)), ZERO).neg();
    const code = r.get('currency');
    return {
      index,
      line: r.line,
      hash: hashes[index]!,
      file: {
        date: dateText(r.get('date')),
        account: '',
        description: r.get('name'),
        type: r.get('type'),
        symbol: r.get('number').replace(/^0+(?=\d)/, ''),
        // Sales are negative in the file; the type already says so.
        quantity: plain(r.get('quantity')).replace(/^-/, ''),
        price: plain(r.get('price')),
        currency: code === '001' ? 'USD' : code === '000' ? 'ILS' : code,
        gross: '',
        commission: broken ?? (fee.isZero() ? '' : fee.toString()),
        net: plain(r.get('net')),
      },
    };
  });

  // Held before the file = held after the newest row − everything that moved in the file.
  const held = new Map<string, ReturnType<typeof dec>>();
  data.forEach((r, i) => {
    const symbol = out.rows[i]!.file.symbol;
    held.set(symbol, (held.get(symbol) ?? amount(r.get('held'))).minus(amount(r.get('quantity'))));
  });
  out.heldBefore = Object.fromEntries([...held].filter(([, q]) => q.gt(0)).map(([symbol, q]) => [symbol, store6(q)]));
  if (out.rows.some((r) => !isValidDate(r.file.date))) out.heldBefore = {};
  return out;
}

const words = (s: string) => s.toUpperCase().replace(/[^A-Z0-9&]+/g, ' ').trim().split(' ').filter(Boolean);
const FILLER = new Set(['INC', 'LTD', 'CORP', 'COR', 'CO', 'IN', 'CL', 'CLASS', 'HOL', 'THE', 'AND', 'PLC', 'ETF', 'A', 'B', 'C', 'S']);

/**
 * American securities are named by the bank's number and a cut-off English name. A security without a
 * number is suggested when its name holds the file's name better than any other does; the owner sees
 * every suggestion, with both prices, before the import.
 */
export function suggestLinks(file: BrokerFile, securities: readonly BrokerSecurity[]): BrokerLinks {
  const links: BrokerLinks = {};
  if (file.format !== 'mizrahi') return links;
  const free = securities.filter((s) => s.currency === 'USD' && !s.referenceNo).map((s) => ({ id: s.id, words: words(s.name) }));
  for (const r of file.rows) {
    const { symbol, description, currency } = r.file;
    if (currency !== 'USD' || links[symbol] !== undefined || securities.some((s) => s.referenceNo === symbol)) continue;
    const wanted = words(description).filter((w) => !FILLER.has(w));
    if (!wanted.length || wanted[0]!.length < 3) continue;
    const scored = free
      .map((s) => ({ id: s.id, score: wanted.filter((w) => s.words.some((x) => x.startsWith(w))).length, first: s.words.some((x) => x.startsWith(wanted[0]!)) }))
      .filter((s) => s.first)
      .sort((a, b) => b.score - a.score);
    if (scored[0] && scored[0].score !== scored[1]?.score) links[symbol] = scored[0].id;
  }
  // One security cannot answer to two numbers.
  const targets = Object.values(links);
  return Object.fromEntries(Object.entries(links).filter(([, id]) => targets.filter((t) => t === id).length === 1));
}
