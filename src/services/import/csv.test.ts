import { describe, expect, it } from 'vitest';
import { clean, parseCsv, parseNumberCell, readTable, rowHashes, sha256Hex } from './csv';

describe('parseCsv', () => {
  it('handles BOM, quotes, escaped quotes, commas and line breaks inside quotes', () => {
    const text = '﻿a,b,c\r\n1,"x, y","say ""hi"""\r\n2,"multi\nline",\n';
    const rows = parseCsv(text);
    expect(rows.map((r) => r.cells)).toEqual([
      ['a', 'b', 'c'],
      ['1', 'x, y', 'say "hi"'],
      ['2', 'multi\nline', ''],
    ]);
    expect(rows[1]!.raw).toBe('1,"x, y","say ""hi"""');
    expect(rows[2]!.line).toBe(3);
  });

  it('accepts LF, CR and a missing final line end, and drops blank lines', () => {
    expect(parseCsv('a,b\n\n1,2').map((r) => r.cells)).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a,b\r1,2\r').map((r) => r.cells)).toEqual([['a', 'b'], ['1', '2']]);
  });
});

describe('readTable', () => {
  it('matches headers by trimmed text and reports missing ones', () => {
    const t = readTable(' טיקר ,שם\nNVDA , Nvidia \n', { name: ['שם'], ticker: ['טיקר'], price: ['מחיר'] });
    expect(t.missing).toEqual(['price']);
    expect(t.rows[0]!.values).toEqual({ name: 'Nvidia', ticker: 'NVDA', price: '' });
  });
});

describe('hashes and cells', () => {
  it('hashes with SHA-256 and keeps identical lines apart by occurrence', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const [a, b, c] = await rowHashes(['x,1', 'x,1 ', 'y']);
    expect(a).toBe(await sha256Hex('x,1'));
    expect(b).not.toBe(a);
    expect(c).toBe(await sha256Hex('y'));
  });

  it('cleans error values and parses number cells', () => {
    expect(clean(' #VALUE! ')).toBe('');
    expect(parseNumberCell(' $1,179.83 ')).toBe(1179.83);
    expect(parseNumberCell('')).toBeNull();
    expect(parseNumberCell('abc')).toBeUndefined();
  });
});
