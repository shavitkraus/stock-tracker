import { describe, expect, it } from 'vitest';
import { accountDefaultCommission, defaultCommission, isEmptyFeeSet, type AccountFees, type FeeSet } from './fees';

const set = (p: Partial<FeeSet>): FeeSet => ({ perUnit: null, minimum: null, ...p });

// The owner's example (2026-12-07): options min $2; stocks min $2 and $0.01 per share;
// ₪4.5 minimum and 5 agorot per share. There is no fixed per-trade amount.
const OWNER: AccountFees = {
  STOCK_USD: set({ minimum: 2, perUnit: 0.01 }),
  STOCK_ILS: set({ minimum: 4.5, perUnit: 0.05 }),
  OPTION_USD: set({ minimum: 2 }),
};

describe('defaultCommission — the owner example', () => {
  it('stocks in $: the higher of $2 and $0.01 per share', () => {
    expect(defaultCommission(OWNER.STOCK_USD, 100)).toBe(2);
    expect(defaultCommission(OWNER.STOCK_USD, 500)).toBe(5);
  });

  it('stocks in ₪: the higher of ₪4.50 and 5 agorot per share', () => {
    expect(defaultCommission(OWNER.STOCK_ILS, 50)).toBe(4.5);
    expect(defaultCommission(OWNER.STOCK_ILS, 200)).toBe(10);
  });

  it('options in $: the $2 minimum for 3 contracts (bought or sold)', () => {
    expect(defaultCommission(OWNER.OPTION_USD, 3)).toBe(2);
    expect(defaultCommission(OWNER.OPTION_USD, -3)).toBe(2);
  });

  it('picks the set by instrument and money currency (agorot → ₪)', () => {
    expect(accountDefaultCommission(OWNER, 'STOCK', 'USD', 500)).toBe(5);
    expect(accountDefaultCommission(OWNER, 'STOCK', 'ILA', 200)).toBe(10);
    expect(accountDefaultCommission(OWNER, 'STOCK', 'ILS', 50)).toBe(4.5);
    expect(accountDefaultCommission(OWNER, 'OPTION', 'USD', 3)).toBe(2);
    expect(accountDefaultCommission(OWNER, 'OPTION', 'ILA', 3)).toBeNull();
    expect(accountDefaultCommission(undefined, 'STOCK', 'USD', 3)).toBeNull();
  });
});

describe('defaultCommission — rules', () => {
  it('an empty or missing set fills nothing', () => {
    expect(defaultCommission(undefined, 10)).toBeNull();
    expect(defaultCommission(null, 10)).toBeNull();
    expect(defaultCommission(set({}), 10)).toBeNull();
    expect(isEmptyFeeSet(set({}))).toBe(true);
    expect(isEmptyFeeSet(set({ minimum: 0 }))).toBe(false);
  });

  it('quantity × per unit, at least the minimum', () => {
    expect(defaultCommission(set({ perUnit: 0.02 }), 100)).toBe(2);
    expect(defaultCommission(set({ perUnit: 0.02, minimum: 5 }), 100)).toBe(5);
    expect(defaultCommission(set({ perUnit: 0.02, minimum: 1 }), 100)).toBe(2);
    expect(defaultCommission(set({ minimum: 7 }), 0)).toBe(7);
    expect(defaultCommission(set({ perUnit: 0.65 }), -4)).toBe(2.6);
  });

  it('rounds to 2 dp (half up) without float noise', () => {
    expect(defaultCommission(set({ perUnit: 0.005 }), 333)).toBe(1.67);
    expect(defaultCommission(set({ perUnit: 0.1 }), 3)).toBe(0.3);
    expect(defaultCommission(set({ perUnit: 0.0035 }), 1001)).toBe(3.5);
  });

  it('a quantity that is not a number gives null', () => {
    expect(defaultCommission(set({ minimum: 2 }), Number.NaN)).toBeNull();
  });
});
