import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { read } from 'xlsx';
import { exportFileName, toCell, workbookBytes } from './excel';

describe('excel export', () => {
  const bytes = workbookBytes([
    {
      name: 'portfolio',
      rtl: true,
      columns: [{ header: 'טיקר' }, { header: 'כמות' }, { header: 'תאריך' }, { header: 'עדכון' }, { header: 'שווי', format: '#,##0.00' }],
      rows: [
        ['NVDA', 10, { date: '2026-11-15' }, { dateTime: '2026-11-15T07:17:00Z' }, 1798.3],
        ['TEVA', 2.5, null, null, -12.5],
      ],
      totals: [['סה״כ', null, null, null, 1785.8]],
    },
  ]);

  it('writes real numbers and dates', () => {
    const wb = read(bytes, { cellDates: false });
    const ws = wb.Sheets.portfolio!;
    expect(ws.A1?.v).toBe('טיקר');
    expect(ws.B2).toMatchObject({ t: 'n', v: 10 });
    // 2026-11-15 = Excel serial 46341
    expect(ws.C2).toMatchObject({ t: 'n', v: 46341 });
    // 07:17 UTC = 09:17 in Jerusalem (winter, UTC+2)
    expect(ws.D2?.v).toBeCloseTo(46341 + (9 * 60 + 17) / 1440, 6);
    expect(ws.E3?.v).toBe(-12.5);
    expect(ws.E4?.v).toBe(1785.8);
    expect(ws['!ref']).toBe('A1:E4');
  });

  it('freezes the header row and sets right-to-left', () => {
    const xml = strFromU8(unzipSync(bytes)['xl/worksheets/sheet1.xml']!);
    expect(xml).toContain('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    expect(xml).toMatch(/<sheetView[^>]*rightToLeft="1"/);
  });

  it('skips empty cells and names the file', () => {
    expect(toCell(null)).toBeNull();
    expect(toCell('')).toBeNull();
    expect(toCell(10, '#,##0.######')).toMatchObject({ v: 10, z: '#,##0' });
    expect(toCell(2.5, '#,##0.######')).toMatchObject({ v: 2.5, z: '#,##0.######' });
    expect(toCell(10, '#,##0.00')).toMatchObject({ z: '#,##0.00' });
    expect(exportFileName('portfolio', new Date('2026-11-15T07:17:00Z'))).toBe('portfolio_2026-11-15_0917.xlsx');
  });

  it('writes outline levels only when asked', () => {
    const sheet = { name: 's', rtl: false, columns: [{ header: 'a' }], rows: [['x'], ['y'], ['z']] };
    const xmlOf = (b: Uint8Array) => strFromU8(unzipSync(b)['xl/worksheets/sheet1.xml']!);
    const grouped = xmlOf(workbookBytes([{ ...sheet, rowLevels: [0, 1, 1] }]));
    expect(grouped).toMatch(/<row r="3"[^>]*outlineLevel="1"/);
    expect(grouped).toMatch(/<row r="4"[^>]*outlineLevel="1"/);
    expect(grouped).not.toMatch(/<row r="2"[^>]*outlineLevel/);
    expect(xmlOf(workbookBytes([sheet]))).not.toContain('outlineLevel');
  });
});
