// Short sales (SPEC_ADDENDUM §N) from the engine to the reports, on one history:
// buy 5 @ 10, sell 15 @ 20 short, buy back 4 @ 15; the price is now 12.
import { beforeEach, describe, expect, it } from 'vitest';
import { fifoMatch } from '../../../domain/fifo';
import { computeHoldings, findIntegrityViolations } from '../../../domain/holdings';
import { computePortfolio } from '../../../domain/portfolio';
import { dec } from '../../../domain/money';
import { mkSecurity, mkTx, resetIds, units } from '../../../test/helpers';
import { buildDraft, heldOptions, newFormState } from '../transactions/txForm';
import { activityReport } from './activity/activityRows';
import { defaultPairsFilters, pairsLines, pairsReport } from './pairs/pairsRows';

const S = mkSecurity({ id: 1, ticker: 'S', currentPrice: 12 });
const account = { id: 1, name: 'A', isActive: true };
const trade = (type: 'BUY' | 'SELL', tradeDate: string, quantity: number, price: number, isShort = false) =>
  mkTx({ type, tradeDate, securityId: 1, quantity, price, currency: 'USD', isShort });
const history = (short = true) => [trade('BUY', '2026-01-01', 5, 10), trade('SELL', '2026-01-02', 15, 20, short), trade('BUY', '2026-01-03', 4, 15)];
const n = (d: { toNumber(): number } | null | undefined) => (d ? d.toNumber() : d);

describe('short sales', () => {
  beforeEach(resetIds);

  it('only a marked sale may go below zero, and only it makes a position', () => {
    expect(findIntegrityViolations(history())).toEqual([]);
    expect(findIntegrityViolations(history(false))).toHaveLength(1);
    const h = computeHoldings(history()).get('1:1')!;
    expect([n(h.quantity), n(h.avgCost), h.firstEntryDate]).toEqual([-6, 20, '2026-01-02']);
    expect(computeHoldings(history(false)).size).toBe(0);
  });

  it('selling more short averages the sale price; buying beyond the short opens a holding', () => {
    const more = [...history(), trade('SELL', '2026-01-04', 6, 10, true)];
    expect(n(computeHoldings(more).get('1:1')!.avgCost)).toBe(15);
    const h = computeHoldings([...history(), trade('BUY', '2026-01-04', 10, 13)]).get('1:1')!;
    expect([n(h.quantity), n(h.avgCost), h.firstEntryDate]).toEqual([4, 13, '2026-01-04']);
    expect(computeHoldings([...history(), trade('BUY', '2026-01-04', 6, 13)]).size).toBe(0);
  });

  it('FIFO: a purchase closes the oldest short first and realises proceeds − cost', () => {
    const f = fifoMatch([...history(), trade('BUY', '2026-01-04', 10, 13)], units(S));
    expect(f.matches.map((m) => [m.short, n(m.quantity), n(m.profitLoss), n(m.profitLossPct)])).toEqual([
      [false, 5, 50, 100],
      [true, 4, 20, 25],
      [true, 6, 42, 35],
    ]);
    expect(f.openLots.map((l) => n(l.remaining))).toEqual([4]);
    expect([f.openShorts, f.unmatchedSells]).toEqual([[], []]);
    expect(fifoMatch(history(), units(S)).openShorts.map((s) => [n(s.remaining), n(s.proceeds)])).toEqual([[6, 120]]);
  });

  it('portfolio: gains when the price falls', () => {
    const { rows, totals } = computePortfolio({
      holdings: [...computeHoldings(history()).values()], securities: new Map([[1, S]]), cash: new Map(), scope: new Set([1]), rate: dec(3.5),
    });
    expect([n(rows[0]!.marketValue), n(rows[0]!.purchaseCost), n(rows[0]!.profitLoss), n(rows[0]!.profitLossPct)]).toEqual([-72, -120, 48, 40]);
    expect([n(totals.inUsd.value), n(totals.profitLossPct), n(rows[0]!.pctOfPortfolio)]).toEqual([-72, 40, -100]);
  });

  it('activity report: the purchase realises the short, the summary adds both kinds', () => {
    const r = activityReport({ transactions: history(), securities: new Map([[1, S]]), scope: new Set([1]), filters: { search: '', range: { from: null, to: null } }, today: '2026-02-01' });
    expect(r.rows.map((x) => [x.kind, n(x.quantityAfter), n(x.realised), n(x.unrealised)])).toEqual([
      ['action', 5, null, 10],
      ['action', -10, 50, 80],
      ['action', -6, 20, 48],
      ['summary', -6, 70, 48],
    ]);
    const summary = r.rows[3]!;
    // 118 on 50 (the first lot), 80 (the part bought back) and 120 (still open).
    expect(summary.kind === 'summary' && [n(summary.totalPl), n(summary.totalPct)]).toEqual([118, 47.2]);
    // Missing history is not a short position.
    const gap = activityReport({ transactions: history(false), securities: new Map([[1, S]]), scope: new Set([1]), filters: { search: '', range: { from: null, to: null } }, today: '2026-02-01' });
    expect(gap.rows[1]).toMatchObject({ unrealised: null, avgCostAfter: null });
  });

  it('pairs report: the short sale with what closed it and what is open; every column adds up', () => {
    const report = (to: string | null = null) =>
      pairsLines(pairsReport({ transactions: history(), securities: new Map([[1, S]]), accounts: new Map([[1, account]]), scope: new Set([1]), filters: defaultPairsFilters({ from: null, to }), rate: null }));
    const row = (l: ReturnType<typeof report>[number]) => [l.kind, n(l.quantity), n(l.buyTotal), n(l.sellTotal), n(l.profitLoss), l.priceVsBuy];
    expect(report().map(row)).toEqual([
      ['buy', 5, 50, null, null, null],
      ['sell', 5, null, 100, 50, 1],
      ['short', 10, null, 200, null, null],
      ['cover', 4, 60, null, 20, 1],
      ['openShort', 6, 72, null, 48, 1],
      ['subtotal', 15, 182, 300, 118, null],
      ['total', null, 182, 300, 118, null],
    ]);
    // Before the purchase the whole short was open.
    expect(report('2026-01-02').filter((l) => l.kind === 'openShort').map((l) => n(l.quantity))).toEqual([10]);
  });

  it('form: a short sale of a security that is not held; an ordinary one is refused', () => {
    const base = { ...newFormState({ today: '2026-01-05', now: '10:00', accountId: 1, type: 'SELL', securityId: 1, quantity: 3, commission: 0, rate: null }), price: '20' };
    const ctx = { unitOf: () => 'USD' as const, available: null };
    expect(buildDraft({ ...base, isShort: true }, ctx).draft).toMatchObject({ type: 'SELL', quantity: 3, isShort: true });
    const txs = history();
    expect(heldOptions(txs, [...computeHoldings(txs).values()], 1, null).size).toBe(0);
  });
});
