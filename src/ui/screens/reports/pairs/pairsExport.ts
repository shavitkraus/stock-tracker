// Excel export of the Buy–Sell Pairs report (spec §9.10 b, §10). Keeps the grouping: each buy row
// is followed by its sell rows and its open remainder (labelled and indented in the "row" column),
// then unmatched sells and the subtotal of the account+security; the grand totals come last,
// followed by the rate used for the converted totals. Sell and open rows also get Excel outline
// level 1 under their buy row.
// Columns follow the on-screen order. Real number and date cells; RTL and frozen header come from
// the shared workbook writer.
import { toMoney, type Decimal } from '../../../../domain/money';
import type { QuoteUnit } from '../../../../domain/types';
import type { ExportCell, ExportColumn, ExportSheet } from '../../../export/excel';
import type { LineKind, PairsColumnId, PairsLine } from './pairsRows';

const QTY_FMT = '#,##0.######';
const PRICE_FMT = '#,##0.00####';
const MONEY_FMT = '#,##0.00';
const PCT_FMT = '0.00';

const FORMATS: Partial<Record<PairsColumnId, string>> = {
  quantity: QTY_FMT,
  price: PRICE_FMT,
  cost: MONEY_FMT,
  openCost: MONEY_FMT,
  proceeds: MONEY_FMT,
  profitLoss: MONEY_FMT,
  profitLossPct: PCT_FMT,
  buyFees: MONEY_FMT,
  sellFees: MONEY_FMT,
  netProfitLoss: MONEY_FMT,
  unrealised: MONEY_FMT,
};

/** Sell and open rows sit under their buy row. */
const INDENTED: ReadonlySet<LineKind> = new Set(['sell', 'open']);

const num = (d: Decimal | null, dp: number): number | null => (d === null ? null : d.toDecimalPlaces(dp).toNumber());

export interface PairsExportInput {
  name: string;
  rtl: boolean;
  lines: readonly PairsLine[];
  order: readonly PairsColumnId[];
  headers: Record<PairsColumnId, string>;
  /** Text of the "row" column, e.g. "Buy", "Sell", "Open", "Subtotal", "Total (₪)". */
  kindLabel: (line: PairsLine) => string;
  accountName: (id: number) => string;
  securityLabel: (id: number) => string;
  currencyLabel: (line: PairsLine) => string;
  unitOf: (securityId: number) => QuoteUnit;
  /** The rate used for the converted totals and its date (spec §5.1); a last row when given. */
  rateNote?: string;
}

export function pairsExportCell(line: PairsLine, col: PairsColumnId, input: PairsExportInput): ExportCell {
  switch (col) {
    case 'kind':
      return `${INDENTED.has(line.kind) ? '    ' : ''}${input.kindLabel(line)}`;
    case 'account':
      return line.accountId === null ? null : input.accountName(line.accountId);
    case 'security':
      return line.securityId === null ? null : input.securityLabel(line.securityId);
    case 'date':
      return line.date ? { date: line.date } : null;
    case 'quantity':
      return num(line.quantity, 6);
    case 'price':
      return line.price === null || line.securityId === null ? null : num(toMoney(line.price, input.unitOf(line.securityId)), 6);
    case 'currency':
      return line.currency ? input.currencyLabel(line) : null;
    case 'profitLossPct':
      return num(line.profitLossPct, 2);
    default:
      return num(line[col], 2);
  }
}

export function pairsExportSheet(input: PairsExportInput): ExportSheet {
  const columns: ExportColumn[] = input.order.map((id) => ({ header: input.headers[id], format: FORMATS[id] }));
  const toRow = (line: PairsLine) => input.order.map((col) => pairsExportCell(line, col, input));
  const isTotal = (l: PairsLine) => l.kind === 'total' || l.kind === 'converted';
  const body = input.lines.filter((l) => !isTotal(l));
  const totals = input.lines.filter(isTotal).map(toRow);
  if (input.rateNote && input.lines.some((l) => l.kind === 'converted')) totals.push(input.order.map((_, i) => (i === 0 ? input.rateNote : null)));
  return {
    name: input.name,
    rtl: input.rtl,
    columns,
    rows: body.map(toRow),
    totals,
    // Sell and open rows are grouped under their buy row (Excel outline, collapsible).
    rowLevels: body.map((l) => (l.nested ? 1 : 0)),
  };
}
