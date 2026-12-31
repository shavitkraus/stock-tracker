import { describe, expect, it } from 'vitest';
import { mkOption } from '../test/helpers';
import {
  optionBrokerName,
  optionChangePct,
  optionCostBasis,
  optionDailyPl,
  optionMarketValue,
  optionExtrinsic,
  optionIntrinsic,
  optionUnrealisedPl,
} from './options';

describe('manual option prices (broker-style figures)', () => {
  it('names the instrument like the broker', () => {
    expect(optionBrokerName('QQQ', '2027-01-15', 600, 'PUT')).toBe("QQQ Jan15'27 600 Put");
    expect(optionBrokerName('HPE', '2026-11-06', 76.5, 'CALL')).toBe("HPE Nov06'26 76.5 Call");
  });

  it('computes a bought option: cost basis, value, change, daily and unrealised P/L', () => {
    const o = mkOption({ quantity: 2, openPrice: 1.5, lastPrice: 2.25, prevPrice: 2 });
    expect(optionCostBasis(o).toNumber()).toBe(300);
    expect(optionMarketValue(o)?.toNumber()).toBe(450);
    expect(optionChangePct(o)?.toNumber()).toBe(12.5);
    expect(optionDailyPl(o)?.toNumber()).toBe(50);
    expect(optionUnrealisedPl(o)?.toNumber()).toBe(150);
  });

  it('signs a written option: negative basis and value, a falling price is a gain', () => {
    const o = mkOption({ side: 'SELL', quantity: -1, openPrice: 5, lastPrice: 3, prevPrice: 4 });
    expect(optionCostBasis(o).toNumber()).toBe(-500);
    expect(optionMarketValue(o)?.toNumber()).toBe(-300);
    expect(optionChangePct(o)?.toNumber()).toBe(-25);
    expect(optionDailyPl(o)?.toNumber()).toBe(100);
    expect(optionUnrealisedPl(o)?.toNumber()).toBe(200);
  });

  it('gives null where no price was entered', () => {
    const none = mkOption({ quantity: 1, openPrice: 1 });
    expect(optionMarketValue(none)).toBeNull();
    expect(optionChangePct(none)).toBeNull();
    expect(optionDailyPl(none)).toBeNull();
    expect(optionUnrealisedPl(none)).toBeNull();
    // First price: value and unrealised P/L, but no change yet.
    const first = mkOption({ quantity: 1, openPrice: 1, lastPrice: 1.2, prevPrice: null });
    expect(optionUnrealisedPl(first)?.toNumber()).toBe(20);
    expect(optionChangePct(first)).toBeNull();
    expect(optionDailyPl(first)).toBeNull();
    // A previous price of 0 has no percentage change.
    expect(optionChangePct(mkOption({ lastPrice: 1, prevPrice: 0 }))).toBeNull();
  });

  it('has no unrealised or daily P/L once closed', () => {
    const o = mkOption({ quantity: 1, openPrice: 1, lastPrice: 2, prevPrice: 1.5, closePrice: 2, closeDate: '2026-11-10', closeReason: 'CLOSED' });
    expect(optionUnrealisedPl(o)).toBeNull();
    expect(optionDailyPl(o)).toBeNull();
  });
});

describe('intrinsic and extrinsic price', () => {
  const call = mkOption({ optionType: 'CALL', side: 'SELL', quantity: -1, strike: 100, lastPrice: 12.25 });
  const put = mkOption({ optionType: 'PUT', strike: 50, lastPrice: 1.5 });

  it('splits the last price, per share, whatever the side', () => {
    expect(optionIntrinsic(call, 110.5)?.toNumber()).toBe(10.5);
    expect(optionExtrinsic(call, 110.5)?.toNumber()).toBe(1.75);
    expect(optionIntrinsic(put, 40)?.toNumber()).toBe(10);
  });

  it('has no intrinsic price out of the money: all of it is extrinsic', () => {
    expect(optionIntrinsic(put, 60)?.toNumber()).toBe(0);
    expect(optionExtrinsic(put, 60)?.toNumber()).toBe(1.5);
    expect(optionIntrinsic(call, 100)?.toNumber()).toBe(0);
  });

  it('is null without the prices it needs', () => {
    expect(optionIntrinsic(call, null)).toBeNull();
    expect(optionExtrinsic(call, null)).toBeNull();
    expect(optionExtrinsic(mkOption({ strike: 100 }), 110.5)).toBeNull();
  });
});
