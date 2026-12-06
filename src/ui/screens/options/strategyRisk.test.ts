import { describe, expect, it } from 'vitest';
import type { CatalogStrategy } from '../../../domain/strategyCatalog';
import { downsideSlope, netPremium, riskBounds, strategyExtremes } from './strategyRisk';

const mk = (legs: CatalogStrategy['legs']): CatalogStrategy => ({ key: 'x', name: 'X', level: 'NOVICE', group: 'basic', bias: 'NEUTRAL', spot: 100, legs });

const shortPut = mk([{ kind: 'PUT', side: 'SELL', qty: 1, strike: 95, premium: 2.5, label: 'A' }]);
const longCall = mk([{ kind: 'CALL', side: 'BUY', qty: 1, strike: 100, premium: 4.2, label: 'A' }]);
const bullPut = mk([
  { kind: 'PUT', side: 'SELL', qty: 1, strike: 95, premium: 2.5, label: 'B' },
  { kind: 'PUT', side: 'BUY', qty: 1, strike: 90, premium: 1.5, label: 'A' },
]);
const calendar = mk([
  { kind: 'CALL', side: 'SELL', qty: 1, strike: 100, premium: 4.2, label: 'A' },
  { kind: 'CALL', side: 'BUY', qty: 1, strike: 100, premium: 6, label: 'A', expiry: 'FAR' },
]);

describe('strategyRisk', () => {
  it('measures the slope below the lowest strike', () => {
    expect(downsideSlope(shortPut)).toBeCloseTo(100); // loses $100 per $1 the price falls
    expect(downsideSlope(longCall)).toBe(0);
    expect(downsideSlope(bullPut)).toBe(0);
    expect(downsideSlope(calendar)).toBe(0);
  });

  it('gives bounds, with LARGE when only a price of 0 bounds the loss', () => {
    expect(riskBounds(shortPut)).toEqual({ maxProfit: 'LIMITED', maxLoss: 'LARGE' });
    expect(riskBounds(longCall)).toEqual({ maxProfit: 'UNLIMITED', maxLoss: 'LIMITED' });
    expect(riskBounds(bullPut)).toEqual({ maxProfit: 'LIMITED', maxLoss: 'LIMITED' });
    expect(riskBounds(calendar)).toEqual({ maxProfit: 'LIMITED', maxLoss: 'LIMITED' });
  });

  it('gives signed extremes over [0, ∞): the max loss is negative, unlimited is null', () => {
    expect(strategyExtremes(shortPut)).toEqual({ maxProfit: 250, maxLoss: -9250 });
    expect(strategyExtremes(longCall)).toEqual({ maxProfit: null, maxLoss: -420 });
    const bp = strategyExtremes(bullPut)!;
    expect(bp.maxProfit).toBeCloseTo(100);
    expect(bp.maxLoss).toBeCloseTo(-400);
    expect(strategyExtremes(calendar)).toBeNull();
  });

  it('computes the net debit or credit of the example', () => {
    expect(netPremium(longCall)).toEqual({ kind: 'DEBIT', amount: 420 });
    expect(netPremium(bullPut)).toEqual({ kind: 'CREDIT', amount: 100 });
    expect(netPremium(calendar)).toEqual({ kind: 'DEBIT', amount: 180 });
    expect(netPremium(mk([]))).toEqual({ kind: 'EVEN', amount: 0 });
  });
});
