import { describe, expect, it } from 'vitest';
import type { Row } from '../../../db/protocol';
import { blobHex, buildCsv, buildJson, buildRawSheet, csvField, dataFileName, jsonValue, rawText } from './dataExport';

const ROWS: Row[] = [
  { id: 1, name: 'Apple, Inc.', notes: 'said "hi"\nbye', price: 12.5, blob: new Uint8Array([0, 255, 16]) },
  { id: 2, name: 'מניה', notes: null, price: null, blob: null },
];

describe('Data area export', () => {
  it('writes raw text: NULL empty, blobs as hex, numbers unformatted', () => {
    expect(rawText(null)).toBe('');
    expect(rawText(undefined)).toBe('');
    expect(rawText(12.5)).toBe('12.5');
    expect(rawText(10n)).toBe('10');
    expect(blobHex(new Uint8Array([0, 255, 16]))).toBe("x'00ff10'");
  });

  it('quotes CSV fields only when needed', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "x"')).toBe('"say ""x"""');
    expect(csvField(' lead')).toBe('" lead"');
  });

  it('builds CSV with the real column names in the given order', () => {
    expect(buildCsv(['name', 'id', 'notes', 'price'], ROWS)).toBe(
      'name,id,notes,price\r\n"Apple, Inc.",1,"said ""hi""\nbye",12.5\r\nמניה,2,,\r\n',
    );
  });

  it('builds JSON objects with null for NULL and only the chosen columns', () => {
    expect(JSON.parse(buildJson(['id', 'price', 'blob'], ROWS))).toEqual([
      { id: 1, price: 12.5, blob: "x'00ff10'" },
      { id: 2, price: null, blob: null },
    ]);
    expect(jsonValue(2n ** 60n)).toBe('1152921504606846976');
    expect(jsonValue(42n)).toBe(42);
  });

  it('builds a sheet of raw cells', () => {
    const sheet = buildRawSheet('accounts', ['id', 'name', 'notes'], ROWS, true);
    expect(sheet.columns.map((c) => c.header)).toEqual(['id', 'name', 'notes']);
    expect(sheet.rows).toEqual([
      [1, 'Apple, Inc.', 'said "hi"\nbye'],
      [2, 'מניה', null],
    ]);
    expect(sheet.rtl).toBe(true);
  });

  it('names files with the time in Israel', () => {
    // 2026-12-06 10:05 UTC = 12:05 in Israel (winter time).
    expect(dataFileName('data_accounts', 'csv', new Date('2026-12-06T10:05:00Z'))).toBe('data_accounts_2026-12-06_1205.csv');
  });
});
