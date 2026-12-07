import { describe, expect, it } from 'vitest';
import { insertText, isRunShortcut, nextTabIndex, sqlIdent, statementToRun } from './editorText';
import { cellText, resultCsv, resultJsonRows, resultSheet, uniqueHeaders, type ResultTable } from './resultExport';

const result: ResultTable = {
  columns: [
    { name: 'id', declaredType: 'INTEGER' },
    { name: 'name', declaredType: 'TEXT' },
    { name: 'id', declaredType: 'INTEGER' },
    { name: 'blob', declaredType: null },
    { name: 'big', declaredType: null },
  ],
  rows: [
    [1, 'דירה - אינטר', 7, new Uint8Array([1, 2, 3]), 12n],
    [2, 'a, "quoted"\nline', null, null, 9007199254740993n],
  ],
};

describe('SQL result export', () => {
  it('makes duplicate column names unique', () => {
    expect(uniqueHeaders(result.columns)).toEqual(['id', 'name', 'id_2', 'blob', 'big']);
    expect(uniqueHeaders([{ name: 'a', declaredType: null }, { name: 'a_2', declaredType: null }, { name: 'a', declaredType: null }])).toEqual(['a', 'a_2', 'a_3']);
  });

  it('shows raw cell text', () => {
    expect(cellText(null)).toBe('');
    expect(cellText(new Uint8Array(5))).toBe('<5 bytes>');
    expect(cellText(1.5)).toBe('1.5');
    expect(cellText(10n)).toBe('10');
  });

  it('builds one XLSX sheet with raw values (numbers stay numbers)', () => {
    const sheet = resultSheet(result, { rtl: true });
    expect(sheet.name).toBe('query');
    expect(sheet.rtl).toBe(true);
    expect(sheet.columns.map((c) => c.header)).toEqual(['id', 'name', 'id_2', 'blob', 'big']);
    expect(sheet.rows[0]).toEqual([1, 'דירה - אינטר', 7, '<3 bytes>', 12]);
    // A bigint beyond 2^53 is kept exactly as text.
    expect(sheet.rows[1]![4]).toBe('9007199254740993');
    expect(sheet.rows[1]![2]).toBeNull();
  });

  it('writes RFC 4180 CSV with BOM and CRLF', () => {
    const csv = resultCsv(result);
    expect(csv.startsWith('﻿id,name,id_2,blob,big\r\n')).toBe(true);
    expect(csv).toContain('1,דירה - אינטר,7,<3 bytes>,12\r\n');
    expect(csv).toContain('2,"a, ""quoted""\nline",,,9007199254740993\r\n');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('writes JSON rows keyed by column name', () => {
    expect(resultJsonRows(result)).toEqual([
      { id: 1, name: 'דירה - אינטר', id_2: 7, blob: '<3 bytes>', big: 12 },
      { id: 2, name: 'a, "quoted"\nline', id_2: null, blob: null, big: '9007199254740993' },
    ]);
  });
});

describe('SQL editor text', () => {
  it('quotes names only when needed', () => {
    expect(sqlIdent('accounts')).toBe('accounts');
    expect(sqlIdent('v_cash')).toBe('v_cash');
    expect(sqlIdent('my col')).toBe('"my col"');
    expect(sqlIdent('a"b')).toBe('"a""b"');
    expect(sqlIdent('1abc')).toBe('"1abc"');
  });

  it('inserts at the caret, replacing a selection, with a separating space after a word', () => {
    expect(insertText('SELECT * FROM ', 14, 14, 'accounts')).toEqual({ value: 'SELECT * FROM accounts', caret: 22 });
    expect(insertText('SELECT name', 11, 11, 'id')).toEqual({ value: 'SELECT name id', caret: 14 });
    expect(insertText('SELECT x FROM t', 7, 8, 'name')).toEqual({ value: 'SELECT name FROM t', caret: 11 });
    expect(insertText('', 5, 9, 'a')).toEqual({ value: 'a', caret: 1 });
  });

  it('runs the selection when there is one, else everything', () => {
    const text = 'SELECT 1;\nSELECT 2;';
    expect(statementToRun(text, 10, 19)).toBe('SELECT 2;');
    expect(statementToRun(text, 3, 3)).toBe(text);
    expect(statementToRun(text, 9, 10)).toBe(text); // blank selection
  });

  it('moves between tabs with arrows (flipped in RTL), Home and End', () => {
    expect(nextTabIndex(0, 2, 'ArrowRight', false)).toBe(1);
    expect(nextTabIndex(0, 2, 'ArrowRight', true)).toBe(1); // wraps
    expect(nextTabIndex(0, 3, 'ArrowLeft', true)).toBe(1);
    expect(nextTabIndex(0, 3, 'ArrowLeft', false)).toBe(2);
    expect(nextTabIndex(1, 3, 'ArrowRight', true)).toBe(0);
    expect(nextTabIndex(2, 3, 'Home', false)).toBe(0);
    expect(nextTabIndex(0, 3, 'End', true)).toBe(2);
    expect(nextTabIndex(0, 3, 'Enter', false)).toBeNull();
  });

  it('recognises Ctrl+Enter and Cmd+Enter', () => {
    expect(isRunShortcut({ key: 'Enter', ctrlKey: true, metaKey: false })).toBe(true);
    expect(isRunShortcut({ key: 'Enter', ctrlKey: false, metaKey: true })).toBe(true);
    expect(isRunShortcut({ key: 'Enter', ctrlKey: false, metaKey: false })).toBe(false);
    expect(isRunShortcut({ key: 'Enter', ctrlKey: true, metaKey: false, altKey: true })).toBe(false);
    expect(isRunShortcut({ key: 'a', ctrlKey: true, metaKey: false })).toBe(false);
  });
});
