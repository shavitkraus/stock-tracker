// Opens a broker's file, whichever broker it is from: Interactive Brokers' CSV (§M), Meitav's
// Excel report (§P) or Mizrahi's report (§R). The content decides, not the file name.
import { read, utils } from 'xlsx';
import { parseBrokerFile, type BrokerFile } from './brokerCsv';
import { htmlRows, isMizrahiReport, parseMizrahiReport } from './mizrahi';
import { isMeitavSheet, parseMeitavSheet, type SheetCell } from './meitav';

export async function readBrokerFile(bytes: ArrayBuffer, fileName: string): Promise<BrokerFile> {
  const head = new Uint8Array(bytes.slice(0, 2));
  // "PK": an .xlsx file; D0 CF: the older .xls.
  const workbook = (head[0] === 0x50 && head[1] === 0x4b) || (head[0] === 0xd0 && head[1] === 0xcf);
  if (!workbook) {
    const text = new TextDecoder(head[0] === 0xff && head[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(bytes);
    const rows = /<table/i.test(text) ? htmlRows(text) : [];
    return isMizrahiReport(rows) ? parseMizrahiReport(rows, fileName) : parseBrokerFile(text, fileName);
  }
  const book = read(new Uint8Array(bytes));
  const sheets = book.SheetNames.map((n) => utils.sheet_to_json<SheetCell[]>(book.Sheets[n]!, { header: 1, raw: true, defval: null, blankrows: true }));
  return parseMeitavSheet(sheets.find(isMeitavSheet) ?? [], fileName);
}

/** The account a file belongs to: its own account number, or one written in the file's name (Meitav's has none inside). */
export function accountOfFile<A extends { id: number; accountNumber: string | null }>(file: BrokerFile, accounts: readonly A[]): A | undefined {
  // Mizrahi writes branch-account.
  const numbers = file.account ? [file.account, ...file.account.split('-').slice(1)] : (file.fileName.match(/\d{5,}/g) ?? []);
  const found = accounts.filter((a) => a.accountNumber && numbers.includes(a.accountNumber.trim()));
  return found.length === 1 ? found[0] : undefined;
}
