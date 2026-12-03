// Excel export of any grid (spec §10): .xlsx with a header row, real number and date cells,
// column widths, frozen header, right-to-left sheet in Hebrew, the totals row where the screen
// has one. File name `<screen>_<yyyy-MM-dd_HHmm>.xlsx`.
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { utils, write, type CellObject, type WorkSheet } from 'xlsx';
import { nowInJerusalem } from '../../domain/dates';

/** A cell value: text, number, or a date ('YYYY-MM-DD') / timestamp (ISO) marked as such. */
export type ExportCell = string | number | null | undefined | { date: string } | { dateTime: string };

export interface ExportColumn {
  header: string;
  /** Excel number format for numeric cells, e.g. '#,##0.00'. */
  format?: string;
}

export interface ExportSheet {
  name: string;
  columns: ExportColumn[];
  rows: ExportCell[][];
  /** Totals rows appended after the data. */
  totals?: ExportCell[][];
  rtl: boolean;
  /** Optional outline (group) level per data row, aligned with `rows`; 0 or missing = none. */
  rowLevels?: readonly (number | undefined)[];
}

const DATE_FMT = 'dd/mm/yyyy';
const DATETIME_FMT = 'dd/mm/yyyy hh:mm';

/** Excel serial date (1900 system) from calendar fields, without time-zone shifts. */
function serial(y: number, m: number, d: number, hh = 0, mm = 0): number {
  return (Date.UTC(y, m - 1, d, hh, mm) - Date.UTC(1899, 11, 30)) / 86_400_000;
}

const jerusalemParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jerusalem',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export function toCell(value: ExportCell, format?: string): CellObject | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    // '#,##0.######' shows a whole number as "10." in Excel: drop optional-only decimals for integers.
    const z = format && Number.isInteger(value) ? format.replace(/\.#+$/, '') : format;
    return { t: 'n', v: value, z };
  }
  if (typeof value === 'string') return { t: 's', v: value };
  if ('date' in value) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.date);
    return m ? { t: 'n', v: serial(+m[1]!, +m[2]!, +m[3]!), z: DATE_FMT } : { t: 's', v: value.date };
  }
  const d = new Date(value.dateTime);
  if (Number.isNaN(d.getTime())) return { t: 's', v: value.dateTime };
  // Timestamps are shown in Asia/Jerusalem, as on screen.
  const p = Object.fromEntries(jerusalemParts.formatToParts(d).map((x) => [x.type, x.value]));
  return { t: 'n', v: serial(+p.year!, +p.month!, +p.day!, +p.hour!, +p.minute!), z: DATETIME_FMT };
}

function cellText(c: CellObject | null): string {
  if (!c) return '';
  if (c.z === DATE_FMT) return '00/00/0000';
  if (c.z === DATETIME_FMT) return '00/00/0000 00:00';
  return typeof c.v === 'number' ? c.v.toLocaleString('en-US', { maximumFractionDigits: 6 }) : String(c.v);
}

export function buildSheet(sheet: ExportSheet): WorkSheet {
  const ws: WorkSheet = {};
  const all = [...sheet.rows, ...(sheet.totals ?? [])];
  const widths = sheet.columns.map((c) => Math.max(8, c.header.length + 2));
  sheet.columns.forEach((col, ci) => {
    ws[utils.encode_cell({ r: 0, c: ci })] = { t: 's', v: col.header };
  });
  all.forEach((row, ri) => {
    sheet.columns.forEach((col, ci) => {
      const cell = toCell(row[ci], col.format);
      if (cell) ws[utils.encode_cell({ r: ri + 1, c: ci })] = cell;
      widths[ci] = Math.min(60, Math.max(widths[ci]!, cellText(cell).length + 2));
    });
  });
  ws['!ref'] = utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(all.length, 0), c: Math.max(sheet.columns.length - 1, 0) } });
  ws['!cols'] = widths.map((wch) => ({ wch }));
  if (sheet.rowLevels?.some((l) => (l ?? 0) > 0)) {
    // Row 0 is the header; data row i is sheet row i + 1.
    ws['!rows'] = [{}, ...sheet.rows.map((_, i) => ((sheet.rowLevels![i] ?? 0) > 0 ? { level: sheet.rowLevels![i] } : {}))];
  }
  return ws;
}

/** The community edition does not write frozen panes; add one to every sheet's XML. */
export function freezeHeaderRow(xlsx: Uint8Array): Uint8Array {
  const files = unzipSync(xlsx);
  for (const name of Object.keys(files)) {
    if (!/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) continue;
    const xml = strFromU8(files[name]!);
    const pane = '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>';
    const next = xml.replace(/<sheetView([^>]*?)\/>/, `<sheetView$1>${pane}</sheetView>`);
    files[name] = strToU8(next);
  }
  return zipSync(files);
}

export function workbookBytes(sheets: ExportSheet[]): Uint8Array {
  const wb = utils.book_new();
  for (const s of sheets) utils.book_append_sheet(wb, buildSheet(s), s.name.slice(0, 31));
  wb.Workbook = { ...(wb.Workbook ?? {}), Views: [{ RTL: sheets[0]?.rtl ?? false }] };
  const raw = write(wb, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer;
  return freezeHeaderRow(new Uint8Array(raw));
}

export function exportFileName(screen: string, now: Date = new Date()): string {
  const { date, time } = nowInJerusalem(now);
  return `${screen}_${date}_${time.replace(':', '')}.xlsx`;
}

/** Builds the workbook and starts the download. */
export function downloadWorkbook(screen: string, sheets: ExportSheet[]): void {
  const bytes = workbookBytes(sheets);
  const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = exportFileName(screen);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
