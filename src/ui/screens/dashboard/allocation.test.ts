import { describe, expect, it } from 'vitest';
import { dec } from '../../../domain/money';
import { buildAllocation, OTHER_KEY, type AllocationInput } from './allocation';

const row = (securityId: number, ticker: string, value: number | null, currency: 'USD' | 'ILS' = 'USD'): AllocationInput => ({
  securityId,
  security: { ticker },
  moneyCurrency: currency,
  marketValue: value === null ? null : dec(value),
});

describe('buildAllocation', () => {
  it('converts ILS to USD, sums one security across accounts, sorts by value', () => {
    const a = buildAllocation([row(1, 'NVDA', 100), row(2, 'TEVA', 400, 'ILS'), row(1, 'NVDA', 50)], dec(4))!;
    expect(a.totalUsd.toString()).toBe('250');
    expect(a.slices.map((s) => [s.ticker, s.valueUsd.toString(), s.pct.toString()])).toEqual([
      ['NVDA', '150', '60'],
      ['TEVA', '100', '40'],
    ]);
  });

  it('leaves out unpriced and zero-value holdings', () => {
    const a = buildAllocation([row(1, 'NVDA', 100), row(2, 'X', null), row(3, 'Z', 0)], dec(3.6))!;
    expect(a.slices.map((s) => s.ticker)).toEqual(['NVDA']);
    expect(a.slices[0]!.pct.toString()).toBe('100');
  });

  it('names at most 8 securities; the rest go into Other', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(i + 1, `T${i}`, 100 - i));
    const a = buildAllocation(rows, dec(3.6))!;
    expect(a.slices).toHaveLength(9);
    expect(a.slices[8]).toMatchObject({ key: OTHER_KEY, members: ['T8', 'T9'] });
    expect(buildAllocation(rows.slice(0, 8), dec(3.6))!.slices).toHaveLength(8);
  });

  it('groups slices under 2 % into Other', () => {
    const a = buildAllocation([row(1, 'BIG', 960), row(2, 'S1', 15), row(3, 'S2', 15), row(4, 'MID', 10.1)], dec(3.6))!;
    // total 1000.1: S1 and S2 are 1.4998 % each, MID is 1.0099 % → all three are grouped
    expect(a.slices.map((s) => s.key)).toEqual(['1', OTHER_KEY]);
    const other = a.slices[1]!;
    expect(other.isOther).toBe(true);
    expect(other.valueUsd.toString()).toBe('40.1');
    expect(other.members).toEqual(['S1', 'S2', 'MID']);
    // percentages still add up exactly to 100
    expect(a.slices.reduce((s, x) => s.plus(x.pct), dec(0)).toDecimalPlaces(20).toString()).toBe('100');
  });

  it('exactly 2 % is not grouped; a single small slice keeps its ticker', () => {
    const a = buildAllocation([row(1, 'BIG', 98), row(2, 'TWO', 2)], dec(3.6))!;
    expect(a.slices.map((s) => s.ticker)).toEqual(['BIG', 'TWO']);
    const b = buildAllocation([row(1, 'BIG', 99), row(2, 'ONE', 1)], dec(3.6))!;
    expect(b.slices.map((s) => s.ticker)).toEqual(['BIG', 'ONE']);
  });

  it('decimal precision: no float drift', () => {
    const a = buildAllocation([row(1, 'A', 0.1), row(2, 'B', 0.2)], dec(3.6))!;
    expect(a.totalUsd.toString()).toBe('0.3');
  });

  it('without a rate: null when an ILS holding needs converting, otherwise USD only', () => {
    expect(buildAllocation([row(1, 'NVDA', 100), row(2, 'TEVA', 400, 'ILS')], null)).toBeNull();
    expect(buildAllocation([row(1, 'NVDA', 100)], null)!.slices).toHaveLength(1);
  });

  it('empty input', () => {
    const a = buildAllocation([], dec(3.6))!;
    expect(a.slices).toEqual([]);
    expect(a.totalUsd.isZero()).toBe(true);
  });
});
