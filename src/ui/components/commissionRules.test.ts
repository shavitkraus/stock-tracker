import { describe, expect, it } from 'vitest';
import { autoCommission, commissionDefaultState, feeQuantity } from './commissionRules';

describe('commission auto-fill rules', () => {
  it('a new entry follows the default until the owner types a commission', () => {
    expect(autoCommission(true, '0', 2)).toBe('2');
    expect(autoCommission(true, '2', 2)).toBeNull(); // already there
    expect(autoCommission(true, '2', 5)).toBe('5'); // quantity changed
    expect(autoCommission(false, '3', 5)).toBeNull(); // typed by the owner / an existing record
  });

  it('no fee set: the field is left as it is', () => {
    expect(autoCommission(true, '7', null)).toBeNull();
    expect(commissionDefaultState('7', null)).toEqual({ computed: null, fromDefaults: false, canRecalc: false });
  });

  it('hint when the value is the default, recalculate control otherwise', () => {
    expect(commissionDefaultState('4.5', 4.5)).toMatchObject({ fromDefaults: true, canRecalc: false });
    expect(commissionDefaultState('4.50', 4.5)).toMatchObject({ fromDefaults: true, canRecalc: false });
    expect(commissionDefaultState('3', 4.5)).toMatchObject({ fromDefaults: false, canRecalc: true });
    expect(commissionDefaultState('', 4.5)).toMatchObject({ fromDefaults: false, canRecalc: true });
  });

  it('quantity text: empty is 0, not a number is null', () => {
    expect(feeQuantity('')).toBe(0);
    expect(feeQuantity('1,000')).toBe(1000);
    expect(feeQuantity('abc')).toBeNull();
  });
});
