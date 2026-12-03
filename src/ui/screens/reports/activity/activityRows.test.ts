import { beforeEach, describe, expect, it } from 'vitest';
import { mkSecurity, mkTx, resetIds } from '../../../../test/helpers';
import { fifoMatch, sumMatches } from '../../../../domain/fifo';
import type { Security, Tx } from '../../../../domain/types';
import { TODAY } from '../../../components/filters';
import { pairsReport } from '../pairs/pairsRows';
import {
  activityReport,
  defaultActivityFilters,
  resolveActivityFilters,
  type ActivityActionRow,
  type ActivitySummaryRow,
} from './activityRows';

const ALL = { from: null, to: null };
const TODAY_DATE = '2026-12-03';
const num = (d: { toNumber(): number } | null | undefined) => (d === null || d === undefined ? null : d.toNumber());
const r2 = (d: { toDecimalPlaces(n: number): { toNumber(): number } } | null) => (d === null ? null : d.toDecimalPlaces(2).toNumber());

function run(txs: Tx[], secs: Security[], opts: { scope?: number[]; range?: { from: string | null; to: string | null }; search?: string } = {}) {
  return activityReport({
    transactions: txs,
    securities: new Map(secs.map((s) => [s.id, s])),
    scope: new Set(opts.scope ?? [1]),
    filters: { search: opts.search ?? '', range: opts.range ?? ALL },
    today: TODAY_DATE,
  });
}
const actions = (rows: ReturnType<typeof run>['rows']) => rows.filter((r): r is ActivityActionRow<Tx, Security> => r.kind === 'action');
const summaries = (rows: ReturnType<typeof run>['rows']) => rows.filter((r): r is ActivitySummaryRow<Security> => r.kind === 'summary');

beforeEach(() => resetIds());

describe('activityReport — spec §20.5 / §20.6', () => {
  const sec = mkSecurity({ id: 1, ticker: 'ABC', currentPrice: 12 });
  const history = () => [
    mkTx({ type: 'BUY', securityId: 1, quantity: 10, price: 5, tradeDate: '2026-01-01' }),
    mkTx({ type: 'BUY', securityId: 1, quantity: 5, price: 6, tradeDate: '2026-01-02' }),
    mkTx({ type: 'SELL', securityId: 1, quantity: 15, price: 7, tradeDate: '2026-01-03' }),
  ];

  it('shows the running moving-average position after each buy (§20.5)', () => {
    const rows = actions(run(history(), [sec]).rows);
    expect(rows).toHaveLength(3);
    const afterSecond = rows[1]!;
    expect(num(afterSecond.quantityAfter)).toBe(15);
    expect(afterSecond.avgCostAfter!.toDecimalPlaces(4).toNumber()).toBe(5.3333);
    expect(r2(afterSecond.investedAfter)).toBe(80);
    expect(r2(afterSecond.unrealised)).toBe(100);
    expect(r2(afterSecond.unrealisedPct)).toBe(125);
    expect(afterSecond.realised).toBeNull();
  });

  it('realises 25.00 on cost 80.00 with FIFO on the sale (§20.6)', () => {
    const { rows } = run(history(), [sec]);
    const sell = actions(rows)[2]!;
    expect(r2(sell.realised)).toBe(25);
    expect(r2(sell.realisedCost)).toBe(80);
    expect(r2(sell.realisedPct)).toBe(31.25);
    expect(r2(sell.amount)).toBe(105);
    expect(num(sell.quantityAfter)).toBe(0);
    expect(sell.avgCostAfter).toBeNull();
    expect(sell.unrealised).toBeNull();

    const sum = summaries(rows)[0]!;
    expect(rows.at(-1)).toBe(sum);
    expect(r2(sum.bought)).toBe(80);
    expect(r2(sum.sold)).toBe(105);
    expect(r2(sum.realised)).toBe(25);
    expect(num(sum.quantityAfter)).toBe(0);
    expect(r2(sum.totalPl)).toBe(25);
    expect(r2(sum.totalPct)).toBe(31.25);
  });

  it('sums realised P/L exactly like report (b) (sumMatches of fifoMatch)', () => {
    const txs = [
      ...history(),
      mkTx({ type: 'BUY', securityId: 1, quantity: 7, price: 4, tradeDate: '2026-02-01', commission: 3 }),
      mkTx({ type: 'BUY', securityId: 1, quantity: 3, price: 9, tradeDate: '2026-02-02' }),
      mkTx({ type: 'SELL', securityId: 1, quantity: 8, price: 10, tradeDate: '2026-02-03', commission: 2 }),
      mkTx({ type: 'BUY', accountId: 2, securityId: 1, quantity: 4, price: 2, tradeDate: '2026-02-01' }),
      mkTx({ type: 'SELL', accountId: 2, securityId: 1, quantity: 1, price: 1, tradeDate: '2026-02-05' }),
    ];
    const { rows, totals } = run(txs, [sec], { scope: [1, 2] });
    const fromRows = actions(rows).reduce((acc, r) => acc + (r.realised?.toNumber() ?? 0), 0);
    const expected = sumMatches(fifoMatch(txs, new Map([[1, sec]])).matches, 'profitLoss').USD;
    expect(fromRows).toBeCloseTo(expected.toNumber(), 10);
    expect(summaries(rows)[0]!.realised.eq(expected)).toBe(true);
    expect(totals[0]!.realised.eq(expected)).toBe(true);
  });
});

describe('activityReport — date filter', () => {
  it('computes running figures from the full history and sums only visible rows', () => {
    const sec = mkSecurity({ id: 1, ticker: 'ABC', currentPrice: 12 });
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 10, price: 5, tradeDate: '2025-06-01', isOpening: true }),
      mkTx({ type: 'BUY', securityId: 1, quantity: 5, price: 6, tradeDate: '2026-01-02' }),
      mkTx({ type: 'SELL', securityId: 1, quantity: 3, price: 7, tradeDate: '2026-01-03' }),
      mkTx({ type: 'SELL', securityId: 1, quantity: 2, price: 8, tradeDate: '2026-03-01' }),
    ];
    const { rows } = run(txs, [sec], { range: { from: '2026-01-01', to: '2026-01-31' } });
    const visible = actions(rows);
    expect(visible.map((r) => r.tx.tradeDate)).toEqual(['2026-01-02', '2026-01-03']);
    // The hidden opening buy still counts: 15 units at 5.3333 after the January buy.
    expect(num(visible[0]!.quantityAfter)).toBe(15);
    expect(visible[0]!.avgCostAfter!.toDecimalPlaces(4).toNumber()).toBe(5.3333);
    // FIFO: the January sale consumes the (hidden) opening lot at 5 → 3 × 2 = 6.
    expect(r2(visible[1]!.realised)).toBe(6);
    expect(num(visible[1]!.quantityAfter)).toBe(12);

    const sum = summaries(rows)[0]!;
    expect(r2(sum.bought)).toBe(30);
    expect(r2(sum.sold)).toBe(21);
    expect(r2(sum.realised)).toBe(6); // the March sale is outside the range
    expect(num(sum.quantityAfter)).toBe(12); // position after the last visible row
    expect(r2(sum.investedAfter)).toBe(64);
    expect(r2(sum.unrealised)).toBe(80); // 12 × 12 − 64
    expect(r2(sum.totalPl)).toBe(86);
    // 86 ÷ (15 FIFO cost sold + 64 held) × 100
    expect(r2(sum.totalPct)).toBe(108.86);
  });

  it('values every account in scope at the range end, even one with no action in the range', () => {
    const a = mkSecurity({ id: 1, ticker: 'AAA', name: 'Alpha', currentPrice: 10 });
    const b = mkSecurity({ id: 2, ticker: 'BBB', name: 'Beta', currentPrice: 3 });
    const txs = [
      // account 1: bought before the range, sells after it → 10 held at the range end
      mkTx({ type: 'BUY', accountId: 1, securityId: 1, quantity: 10, price: 5, tradeDate: '2025-05-01' }),
      mkTx({ type: 'SELL', accountId: 1, securityId: 1, quantity: 5, price: 9, tradeDate: '2026-02-10' }),
      // account 2: the only action in the range
      mkTx({ type: 'BUY', accountId: 2, securityId: 1, quantity: 2, price: 8, tradeDate: '2026-01-15' }),
      // Beta: held in account 1, no action in the range
      mkTx({ type: 'BUY', accountId: 1, securityId: 2, quantity: 4, price: 2, tradeDate: '2025-03-01' }),
      // out of scope
      mkTx({ type: 'BUY', accountId: 3, securityId: 1, quantity: 100, price: 1, tradeDate: '2025-03-01' }),
    ];
    const { rows, totals } = run(txs, [a, b], { scope: [1, 2], range: { from: '2026-01-01', to: '2026-01-31' } });
    expect(rows.map((r) => r.key)).toEqual(['tx-3', 'sum-1', 'sum-2']);

    const alpha = summaries(rows)[0]!;
    expect(num(alpha.quantityAfter)).toBe(12);
    expect(r2(alpha.investedAfter)).toBe(66); // 10 × 5 + 2 × 8
    expect(r2(alpha.unrealised)).toBe(54); // 12 × 10 − 66
    expect(r2(alpha.realised)).toBe(0);
    expect(r2(alpha.totalPl)).toBe(54);
    expect(r2(alpha.totalPct)).toBe(81.82); // 54 ÷ 66

    const beta = summaries(rows)[1]!;
    expect(num(beta.quantityAfter)).toBe(4);
    expect(r2(beta.bought)).toBe(0);
    expect(r2(beta.realised)).toBe(0);
    expect(r2(beta.unrealised)).toBe(4); // 4 × 3 − 8
    expect(r2(beta.totalPct)).toBe(50);

    expect(r2(totals[0]!.unrealised)).toBe(58);
    expect(r2(totals[0]!.bought)).toBe(16);
  });

  it('resolves the "today" marker as the range end', () => {
    const sec = mkSecurity({ id: 1, ticker: 'ABC', currentPrice: 1 });
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 1, price: 1, tradeDate: '2026-12-01' }),
      mkTx({ type: 'BUY', securityId: 1, quantity: 1, price: 1, tradeDate: '2026-12-05' }),
    ];
    const { rows } = run(txs, [sec], { range: { from: '2026-11-03', to: TODAY } });
    expect(actions(rows).map((r) => r.tx.tradeDate)).toEqual(['2026-12-01']);
    expect(num(summaries(rows)[0]!.quantityAfter)).toBe(1);
  });

  it('leaves out closed securities without visible rows; default range is one month back', () => {
    const sec = mkSecurity({ id: 1, ticker: 'ABC', currentPrice: 1 });
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 1, price: 1, tradeDate: '2025-01-01' }),
      mkTx({ type: 'SELL', securityId: 1, quantity: 1, price: 2, tradeDate: '2025-02-01' }),
    ];
    const f = defaultActivityFilters('2026-12-03', 'ALL');
    expect(f.range).toEqual({ from: '2026-11-03', to: '2026-12-03' });
    expect(run(txs, [sec], { range: f.range }).rows).toEqual([]);
  });
});

describe('activityReport — scope, grouping and units', () => {
  it('groups by security, then by account, with a running position per account', () => {
    const a = mkSecurity({ id: 1, ticker: 'AAA', name: 'Alpha', currentPrice: 10 });
    const b = mkSecurity({ id: 2, ticker: 'BBB', name: 'Beta', currentPrice: 10 });
    const txs = [
      mkTx({ type: 'BUY', accountId: 2, securityId: 1, quantity: 4, price: 8, tradeDate: '2026-01-01' }),
      mkTx({ type: 'BUY', securityId: 2, quantity: 1, price: 1, tradeDate: '2026-01-01' }),
      mkTx({ type: 'BUY', accountId: 1, securityId: 1, quantity: 2, price: 5, tradeDate: '2026-01-05' }),
      mkTx({ type: 'BUY', accountId: 3, securityId: 1, quantity: 9, price: 1, tradeDate: '2026-01-05' }),
    ];
    const { rows } = run(txs, [a, b], { scope: [1, 2] }); // account 3 is out of scope
    expect(rows.map((r) => r.key)).toEqual(['tx-3', 'tx-1', 'sum-1', 'tx-2', 'sum-2']);
    const acts = actions(rows);
    expect(num(acts[0]!.quantityAfter)).toBe(2);
    expect(num(acts[1]!.quantityAfter)).toBe(4);
    expect(acts[1]!.accountBreak).toBe(true);
    const sum = summaries(rows)[0]!;
    expect(num(sum.quantityAfter)).toBe(6);
    expect(r2(sum.investedAfter)).toBe(42);
    expect(r2(sum.avgCostAfter)).toBe(7);
    expect(r2(sum.unrealised)).toBe(18);
  });

  it('converts agorot to shekels and keeps currencies apart in the totals', () => {
    const tase = mkSecurity({ id: 1, ticker: 'TEVA', exchange: 'TASE', currency: 'ILA', currentPrice: 6000 });
    const us = mkSecurity({ id: 2, ticker: 'MSFT', currentPrice: null });
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 10, price: 5000 }),
      mkTx({ type: 'BUY', securityId: 2, quantity: 1, price: 300 }),
    ];
    const { rows, totals } = run(txs, [tase, us]);
    const teva = actions(rows).find((r) => r.security.id === 1)!;
    expect(teva.moneyCurrency).toBe('ILS');
    expect(r2(teva.amount)).toBe(500);
    expect(r2(teva.investedAfter)).toBe(500);
    expect(r2(teva.unrealised)).toBe(100);
    const msft = summaries(rows).find((r) => r.security.id === 2)!;
    expect(msft.unrealised).toBeNull();
    expect(msft.totalPl).toBeNull();
    expect(totals.map((t) => [t.currency, r2(t.bought), r2(t.unrealised), t.unpricedCount])).toEqual([
      ['ILS', 500, 100, 0],
      ['USD', 300, 0, 1],
    ]);
  });

  it('filters by name or ticker and ignores non-trade transactions', () => {
    const a = mkSecurity({ id: 1, ticker: 'AAA', name: 'Alpha' });
    const b = mkSecurity({ id: 2, ticker: 'BBB', name: 'Beta' });
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 1, price: 1 }),
      mkTx({ type: 'BUY', securityId: 2, quantity: 1, price: 1 }),
      mkTx({ type: 'STOP_LOSS', securityId: 2, quantity: 1, price: 1 }),
      mkTx({ type: 'DEPOSIT', amount: 100, currency: 'USD' }),
    ];
    expect(actions(run(txs, [a, b], { search: 'bet' }).rows).map((r) => r.tx.id)).toEqual([2]);
    expect(actions(run(txs, [a, b]).rows)).toHaveLength(2);
  });
});

describe('activityReport — sales without a matching buy', () => {
  it('leaves realised blank when nothing matched and shows the matched part otherwise', () => {
    const sec = mkSecurity({ id: 1, ticker: 'ABC', currentPrice: 10 });
    const txs = [
      mkTx({ type: 'SELL', securityId: 1, quantity: 3, price: 7, tradeDate: '2026-01-01' }),
      mkTx({ type: 'BUY', securityId: 1, quantity: 2, price: 5, tradeDate: '2026-01-02' }),
      mkTx({ type: 'SELL', securityId: 1, quantity: 5, price: 6, tradeDate: '2026-01-03' }),
    ];
    const { rows, unmatchedCount } = run(txs, [sec]);
    const [first, , last] = actions(rows);
    expect(first!.realised).toBeNull();
    expect(num(first!.unmatched)).toBe(3);
    expect(r2(last!.realised)).toBe(2); // 2 × (6 − 5)
    expect(num(last!.unmatched)).toBe(3);
    expect(unmatchedCount).toBe(2);
    expect(r2(summaries(rows)[0]!.realised)).toBe(2);
  });
});

describe('activityReport agrees with the pairs report (b)', () => {
  it('has the same realised P/L for the same scope, search and date range', () => {
    const a = mkSecurity({ id: 1, ticker: 'AAA', name: 'Alpha', currentPrice: 10 });
    const t = mkSecurity({ id: 2, ticker: 'TEVA', name: 'Teva', exchange: 'TASE', currency: 'ILA', currentPrice: 4000 });
    const txs = [
      mkTx({ type: 'BUY', accountId: 1, securityId: 1, quantity: 10, price: 5, tradeDate: '2025-12-01', isOpening: true }),
      mkTx({ type: 'BUY', accountId: 1, securityId: 1, quantity: 6, price: 7.25, tradeDate: '2026-01-05', commission: 4 }),
      mkTx({ type: 'SELL', accountId: 1, securityId: 1, quantity: 12, price: 9.1, tradeDate: '2026-01-20', commission: 3 }),
      mkTx({ type: 'SELL', accountId: 1, securityId: 1, quantity: 2, price: 3, tradeDate: '2026-03-01' }),
      mkTx({ type: 'BUY', accountId: 2, securityId: 1, quantity: 3, price: 8, tradeDate: '2026-01-02' }),
      mkTx({ type: 'SELL', accountId: 2, securityId: 1, quantity: 1, price: 6.5, tradeDate: '2026-01-25' }),
      mkTx({ type: 'BUY', accountId: 2, securityId: 2, quantity: 50, price: 3550, tradeDate: '2025-11-01' }),
      mkTx({ type: 'SELL', accountId: 2, securityId: 2, quantity: 20, price: 3810, tradeDate: '2026-01-10' }),
      mkTx({ type: 'BUY', accountId: 3, securityId: 1, quantity: 5, price: 1, tradeDate: '2026-01-02' }),
      mkTx({ type: 'SELL', accountId: 3, securityId: 1, quantity: 5, price: 2, tradeDate: '2026-01-03' }),
    ];
    const securities = new Map([a, t].map((s) => [s.id, s]));
    const scope = new Set([1, 2]);
    const accounts = new Map([1, 2, 3].map((id) => [id, { id, name: `Acc ${id}`, isActive: true }]));
    for (const [search, from, to] of [
      ['', '2026-01-01', '2026-01-31'],
      ['', null, null],
      ['teva', '2026-01-01', null],
    ] as const) {
      const act = activityReport({ transactions: txs, securities, scope, filters: { search, range: { from, to } }, today: TODAY_DATE });
      const pairs = pairsReport({
        transactions: txs,
        securities,
        accounts,
        scope,
        filters: { securityIds: [], ticker: search, from, to, order: 'security' },
        rate: null,
      });
      for (const c of pairs.byCurrency) {
        const mine = act.totals.find((x) => x.currency === c.currency)!;
        expect(mine.realised.eq(c.totals.profitLoss)).toBe(true);
      }
      const realisedCurrencies = act.totals.filter((x) => !x.realised.isZero()).map((x) => x.currency);
      for (const c of realisedCurrencies) expect(pairs.byCurrency.some((p) => p.currency === c)).toBe(true);
    }
  });
});

describe('resolveActivityFilters', () => {
  it('falls back to the global account when the remembered one was deleted', () => {
    const ids = new Set([1, 2]);
    expect(resolveActivityFilters({ account: 9 }, TODAY_DATE, 2, ids).account).toBe(2);
    expect(resolveActivityFilters({ account: 9 }, TODAY_DATE, 'ALL', ids).account).toBe('ALL');
    expect(resolveActivityFilters({ account: 1 }, TODAY_DATE, 2, ids).account).toBe(1);
    expect(resolveActivityFilters({ account: 'ALL' }, TODAY_DATE, 2, ids).account).toBe('ALL');
    expect(resolveActivityFilters({}, TODAY_DATE, 1, ids)).toEqual(defaultActivityFilters(TODAY_DATE, 1));
  });
});
