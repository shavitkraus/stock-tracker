import { beforeEach, describe, expect, it } from 'vitest';
import { read } from 'xlsx';
import { fx2, mkSecurity, mkTx, resetIds } from '../../../../test/helpers';
import { TODAY } from '../../../components/filters';
import { workbookBytes } from '../../../export/excel';
import { pairsExportSheet, type PairsExportInput } from './pairsExport';
import {
  defaultPairsFilters,
  moveColumn,
  normaliseColumnOrder,
  PAIRS_COLUMNS,
  PAIRS_EXPORT_ONLY,
  pairsLines,
  pairsReport,
  totalsPct,
  type PairsFilters,
} from './pairsRows';

const accounts = [
  { id: 1, name: 'Beta', isActive: true },
  { id: 2, name: 'Alpha', isActive: true },
  { id: 3, name: 'Old', isActive: false },
];
const accountMap = new Map(accounts.map((a) => [a.id, a]));

const S = mkSecurity({ id: 1, ticker: 'S', name: 'Stock S', currentPrice: 12 });
const T = mkSecurity({ id: 2, ticker: 'TEVA', name: 'Teva', exchange: 'TASE', currency: 'ILA', currentPrice: 1500 });
const Z = mkSecurity({ id: 3, ticker: 'AAA', name: 'Aardvark', currentPrice: null });
const securities = new Map([S, T, Z].map((s) => [s.id, s]));

const ALL_DATES: PairsFilters = { ...defaultPairsFilters({ from: null, to: null }) };

function run(txs: Parameters<typeof pairsReport>[0]['transactions'], filters: Partial<PairsFilters> = {}, rate: number | null = 3.5, scope = new Set([1, 2])) {
  return pairsReport({ transactions: txs, securities, accounts: accountMap, scope, filters: { ...ALL_DATES, ...filters }, rate });
}

/** §20.5 + §20.6: buy 10 @ 5, buy 5 @ 6, sell 15 @ 7. */
const scenario = () => [
  mkTx({ type: 'BUY', tradeDate: '2026-01-01', securityId: 1, quantity: 10, price: 5 }),
  mkTx({ type: 'BUY', tradeDate: '2026-01-02', securityId: 1, quantity: 5, price: 6 }),
  mkTx({ type: 'SELL', tradeDate: '2026-01-03', securityId: 1, quantity: 15, price: 7 }),
];

describe('pairs report — §20.6 FIFO', () => {
  beforeEach(() => resetIds());

  it('pairs each lot with its sell and totals the security', () => {
    const r = run(scenario());
    expect(r.groups).toHaveLength(1);
    const g = r.groups[0]!;
    expect(g.blocks.map((b) => [b.buyQuantity.toNumber(), b.buyPrice, b.sells.length, b.open])).toEqual([
      [10, 5, 1, null],
      [5, 6, 1, null],
    ]);
    const [m1, m2] = [g.blocks[0]!.sells[0]!, g.blocks[1]!.sells[0]!];
    expect([fx2(m1.profitLoss), fx2(m1.profitLossPct)]).toEqual(['20.00', '40.00']);
    expect([fx2(m2.profitLoss), fx2(m2.profitLossPct)]).toEqual(['5.00', '16.67']);
    expect([fx2(g.subtotal.profitLoss), fx2(g.subtotal.cost), fx2(totalsPct(g.subtotal)), fx2(g.subtotal.proceeds)]).toEqual([
      '25.00',
      '80.00',
      '31.25',
      '105.00',
    ]);
    expect(g.subtotal.quantity.toNumber()).toBe(15);
  });

  it('marks the open remainder with its current-price P/L', () => {
    resetIds();
    const txs = [...scenario().slice(0, 2), mkTx({ type: 'SELL', tradeDate: '2026-01-03', securityId: 1, quantity: 12, price: 7 })];
    const g = run(txs).groups[0]!;
    expect(g.blocks[0]!.open).toBeNull();
    const open = g.blocks[1]!.open!;
    expect([open.quantity.toNumber(), fx2(open.cost), fx2(open.marketValue), fx2(open.unrealised)]).toEqual([3, '18.00', '36.00', '18.00']);
    expect(fx2(g.subtotal.unrealised)).toBe('18.00');
    // realised: 10 × (7 − 5) + 2 × (7 − 6)
    expect(fx2(g.subtotal.profitLoss)).toBe('22.00');
  });

  it('allocates fees', () => {
    resetIds();
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 10, price: 5, commission: 2 }),
      mkTx({ type: 'SELL', tradeDate: '2026-01-02', securityId: 1, quantity: 4, price: 7, commission: 1 }),
    ];
    const g = run(txs).groups[0]!;
    expect([fx2(g.subtotal.buyFees), fx2(g.subtotal.sellFees), fx2(g.subtotal.openBuyFees)]).toEqual(['0.80', '1.00', '1.20']);
    expect(fx2(g.blocks[0]!.open!.buyFees)).toBe('1.20');
  });

  it('shows sells without a lot instead of hiding them', () => {
    resetIds();
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 5, price: 5 }),
      mkTx({ type: 'SELL', tradeDate: '2026-01-02', securityId: 1, quantity: 8, price: 7 }),
    ];
    const g = run(txs).groups[0]!;
    expect(g.unmatched.map((u) => [u.quantity.toNumber(), fx2(u.proceeds)])).toEqual([[3, '21.00']]);
    expect(fx2(g.subtotal.profitLoss)).toBe('10.00');
  });

  it('converts agorot prices to shekels', () => {
    resetIds();
    const txs = [
      mkTx({ type: 'BUY', securityId: 2, quantity: 100, price: 1000 }),
      mkTx({ type: 'SELL', tradeDate: '2026-01-02', securityId: 2, quantity: 100, price: 1200 }),
    ];
    const g = run(txs).groups[0]!;
    expect(g.moneyCurrency).toBe('ILS');
    expect([fx2(g.subtotal.cost), fx2(g.subtotal.proceeds), fx2(g.subtotal.profitLoss)]).toEqual(['1000.00', '1200.00', '200.00']);
  });
});

describe('pairs report — filters', () => {
  beforeEach(() => resetIds());

  const history = () => [
    mkTx({ type: 'BUY', tradeDate: '2026-01-01', securityId: 1, quantity: 10, price: 5 }),
    mkTx({ type: 'SELL', tradeDate: '2026-02-01', securityId: 1, quantity: 4, price: 6 }),
    mkTx({ type: 'SELL', tradeDate: '2026-04-01', securityId: 1, quantity: 6, price: 8 }),
    mkTx({ type: 'BUY', tradeDate: '2026-05-01', securityId: 1, quantity: 2, price: 9 }),
  ];

  it('shows pairs by sell date and the remainder open at the end of the period', () => {
    const g = run(history(), { from: '2026-01-15', to: '2026-02-28' }).groups[0]!;
    // the lot bought before the range is shown because one of its sells is in range
    expect(g.blocks).toHaveLength(1);
    expect(g.blocks[0]!.sells.map((m) => m.sellDate)).toEqual(['2026-02-01']);
    // 6 units were still held on 28/02 (sold in April)
    expect(g.blocks[0]!.open!.quantity.toNumber()).toBe(6);
    expect(fx2(g.subtotal.profitLoss)).toBe('4.00');
  });

  it('hides lots fully closed before the range and buys after it', () => {
    const g = run(history(), { from: '2026-04-15', to: null }).groups[0]!;
    expect(g.blocks.map((b) => [b.buyDate, b.sells.length, b.open?.quantity.toNumber()])).toEqual([['2026-05-01', 0, 2]]);
    expect(run(history(), { from: '2026-02-15', to: '2026-03-01' }).groups[0]!.blocks[0]!.sells).toHaveLength(0);
    expect(run(history(), { to: '2025-12-31' }).groups).toHaveLength(0);
  });

  it('resolves a saved "today" end as today, also as the as-of date of open remainders', () => {
    const r = pairsReport({
      transactions: history(),
      securities,
      accounts: accountMap,
      scope: new Set([1]),
      filters: { ...ALL_DATES, from: '2026-01-15', to: TODAY },
      rate: null,
      today: '2026-02-28',
    });
    const g = r.groups[0]!;
    expect(g.blocks).toHaveLength(1);
    expect(g.blocks[0]!.sells.map((m) => m.sellDate)).toEqual(['2026-02-01']);
    expect(g.blocks[0]!.open!.quantity.toNumber()).toBe(6);
    // the same as the explicit date
    const explicit = run(history(), { from: '2026-01-15', to: '2026-02-28' }).groups[0]!;
    expect(fx2(explicit.subtotal.profitLoss)).toBe(fx2(g.subtotal.profitLoss));
  });

  it('ignores saved securities that no longer exist', () => {
    const txs = [mkTx({ type: 'BUY', securityId: 1, quantity: 1, price: 5 }), mkTx({ type: 'BUY', securityId: 2, quantity: 1, price: 5 })];
    // only a deleted security picked: like no pick, every security
    expect(run(txs, { securityIds: [99] }).groups.map((g) => g.security.ticker)).toEqual(['S', 'TEVA']);
    expect(run(txs, { securityIds: [99, 2] }).groups.map((g) => g.security.ticker)).toEqual(['TEVA']);
  });

  it('filters by securities and by ticker or name text', () => {
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 1, price: 5 }),
      mkTx({ type: 'BUY', securityId: 2, quantity: 1, price: 5 }),
      mkTx({ type: 'BUY', securityId: 3, quantity: 1, price: 5 }),
    ];
    const tickers = (f: Partial<PairsFilters>) => run(txs, f).groups.map((g) => g.security.ticker);
    expect(tickers({ securityIds: [2, 3] })).toEqual(['AAA', 'TEVA']);
    expect(tickers({ ticker: 'tev' })).toEqual(['TEVA']);
    expect(tickers({ ticker: 'stock' })).toEqual(['S']);
    expect(tickers({ securityIds: [1], ticker: 'tev' })).toEqual([]);
  });

  it('covers only accounts in scope', () => {
    const txs = [mkTx({ type: 'BUY', securityId: 1, quantity: 1, price: 5, accountId: 3 }), mkTx({ type: 'BUY', securityId: 1, quantity: 1, price: 5 })];
    expect(run(txs).groups.map((g) => g.accountId)).toEqual([1]);
    expect(run(txs, {}, 3.5, new Set([3])).groups.map((g) => g.accountId)).toEqual([3]);
  });
});

describe('pairs report — order and totals', () => {
  beforeEach(() => resetIds());

  const mixed = () => [
    mkTx({ type: 'BUY', accountId: 1, tradeDate: '2026-01-02', securityId: 1, quantity: 10, price: 5 }),
    mkTx({ type: 'BUY', accountId: 1, tradeDate: '2026-01-01', securityId: 1, quantity: 10, price: 4 }),
    mkTx({ type: 'SELL', accountId: 1, tradeDate: '2026-01-05', securityId: 1, quantity: 15, price: 6 }),
    mkTx({ type: 'BUY', accountId: 2, securityId: 1, quantity: 1, price: 10 }),
    mkTx({ type: 'SELL', accountId: 2, tradeDate: '2026-01-03', securityId: 1, quantity: 1, price: 20 }),
    mkTx({ type: 'BUY', accountId: 1, securityId: 2, quantity: 100, price: 1000 }),
    mkTx({ type: 'SELL', accountId: 1, tradeDate: '2026-01-03', securityId: 2, quantity: 100, price: 1350 }),
  ];

  it('orders by account, security, date by default', () => {
    const r = run(mixed());
    expect(r.groups.map((g) => `${accountMap.get(g.accountId)!.name}/${g.security.ticker}`)).toEqual(['Alpha/S', 'Beta/S', 'Beta/TEVA']);
    expect(r.groups[1]!.blocks.map((b) => b.buyDate)).toEqual(['2026-01-01', '2026-01-02']);
  });

  it('can order by security first', () => {
    const r = run(mixed(), { order: 'security' });
    expect(r.groups.map((g) => `${g.security.ticker}/${accountMap.get(g.accountId)!.name}`)).toEqual(['S/Alpha', 'S/Beta', 'TEVA/Beta']);
  });

  it('totals per currency and converted at the rate', () => {
    const r = run(mixed(), {}, 4);
    // USD: Beta 10×(6−4) + 5×(6−5) = 25, Alpha 10; ILS: 350
    expect(r.byCurrency.map((c) => [c.currency, fx2(c.totals.profitLoss), fx2(c.totals.cost)])).toEqual([
      ['ILS', '350.00', '1000.00'],
      ['USD', '35.00', '75.00'],
    ]);
    expect(r.converted.map((c) => [c.currency, fx2(c.totals.profitLoss)])).toEqual([
      ['ILS', '490.00'],
      ['USD', '122.50'],
    ]);
  });

  it('never converts quantities', () => {
    const r = run(mixed(), {}, 4);
    expect(r.converted.every((c) => c.totals.quantity.isZero())).toBe(true);
    expect(pairsLines(r).filter((l) => l.kind === 'total' || l.kind === 'converted').every((l) => l.quantity === null)).toBe(true);
  });

  it('security-first order adds a combined subtotal per security after its account groups', () => {
    const lines = pairsLines(run(mixed(), { order: 'security' }, 4));
    const kinds = lines.map((l) => l.kind).filter((k) => k === 'subtotal' || k === 'securityTotal');
    // S: Alpha, Beta, combined; TEVA: one account, no combined line
    expect(kinds).toEqual(['subtotal', 'subtotal', 'securityTotal', 'subtotal']);
    const st = lines.find((l) => l.kind === 'securityTotal')!;
    // Beta still holds 5 @ 5, now 12: 25 + 10 realised, 35 unrealised
    expect([st.securityId, st.currency, fx2(st.profitLoss), fx2(st.buyTotal), st.quantity?.toNumber()]).toEqual([1, 'USD', '70.00', '100.00', 21]);
    // never with the account-first order
    expect(pairsLines(run(mixed(), {}, 4)).some((l) => l.kind === 'securityTotal')).toBe(false);
  });

  it('the combined subtotal comes only after the last group of its security, even on a partial page', () => {
    const r = run(mixed(), { order: 'security' }, 4);
    const firstPage = pairsLines({ ...r, groups: r.groups.slice(0, 1), byCurrency: [], converted: [] });
    expect(firstPage.some((l) => l.kind === 'securityTotal')).toBe(false);
    const secondPage = pairsLines({ ...r, groups: r.groups.slice(1, 2), byCurrency: [], converted: [] });
    expect(secondPage.at(-1)!.kind).toBe('securityTotal');
  });

  it('every column adds up to the subtotal, and P/L = sell total − buy total', () => {
    resetIds();
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 10, price: 5, commission: 2 }),
      mkTx({ type: 'SELL', tradeDate: '2026-01-02', securityId: 1, quantity: 4, price: 7, commission: 1 }),
    ];
    const lines = pairsLines(run(txs)).filter((l) => l.groupKey !== null);
    const [buy, sell, open, sub] = lines;
    const row = (l: typeof buy) => [l!.buyTotal, l!.sellTotal, l!.fees, l!.profitLoss].map((v) => (v ? fx2(v) : null));
    expect(lines.map((l) => l.kind)).toEqual(['buy', 'sell', 'open', 'subtotal']);
    expect(row(buy)).toEqual(['50.00', null, '2.00', null]);
    expect(row(sell)).toEqual([null, '28.00', '1.00', '8.00']);
    // 6 units at today's 12
    expect(row(open)).toEqual([null, '72.00', null, '42.00']);
    expect(row(sub)).toEqual(['50.00', '100.00', '3.00', '50.00']);
    expect(sub!.profitLoss!.eq(sub!.sellTotal!.minus(sub!.buyTotal!))).toBe(true);
    expect([fx2(sub!.profitLossPct), sub!.quantity!.toNumber(), sub!.unpriced]).toEqual(['100.00', 10, false]);
  });

  it('marks the sale or current price against the buy price', () => {
    const marks = (sellPrice: number) =>
      pairsLines(
        run([
          mkTx({ type: 'BUY', securityId: 1, quantity: 2, price: 5 }),
          mkTx({ type: 'SELL', tradeDate: '2026-01-02', securityId: 1, quantity: 1, price: sellPrice }),
        ]),
      )
        .filter((l) => l.groupKey !== null)
        .map((l) => l.priceVsBuy);
    expect([marks(7), marks(4), marks(5)]).toEqual([
      [null, 1, 1, null],
      [null, -1, 1, null],
      [null, 0, 1, null],
    ]);
  });

  it('open units without a current price are left out of the P/L and flagged', () => {
    const lines = pairsLines(
      run([
        mkTx({ type: 'BUY', securityId: 3, quantity: 10, price: 5 }),
        mkTx({ type: 'SELL', tradeDate: '2026-01-02', securityId: 3, quantity: 4, price: 6 }),
      ]),
    );
    const open = lines.find((l) => l.kind === 'open')!;
    const sub = lines.find((l) => l.kind === 'subtotal')!;
    expect([open.sellTotal, open.profitLoss, open.priceVsBuy]).toEqual([null, null, null]);
    expect([fx2(sub.profitLoss), fx2(sub.profitLossPct), sub.unpriced]).toEqual(['4.00', '20.00', true]);
  });

  it('filters without the open units, or only them', () => {
    const txs = [
      mkTx({ type: 'BUY', securityId: 1, quantity: 10, price: 5 }),
      mkTx({ type: 'SELL', tradeDate: '2026-01-02', securityId: 1, quantity: 4, price: 7 }),
      mkTx({ type: 'BUY', securityId: 2, quantity: 1, price: 100 }),
      mkTx({ type: 'SELL', tradeDate: '2026-01-02', securityId: 2, quantity: 1, price: 120 }),
    ];
    const kinds = (status: PairsFilters['status']) => {
      const lines = pairsLines(run(txs, { status }));
      return lines.filter((l) => l.groupKey !== null).map((l) => l.kind);
    };
    expect(kinds('closed')).toEqual(['buy', 'sell', 'subtotal', 'buy', 'sell', 'subtotal']);
    expect(kinds('open')).toEqual(['buy', 'open', 'subtotal']);
    // The buy line covers the units shown and names the whole lot.
    const buy = pairsLines(run(txs, { status: 'closed' }))[0]!;
    expect([buy.quantity!.toNumber(), buy.lotQuantity!.toNumber(), fx2(buy.buyTotal)]).toEqual([4, 10, '20.00']);
    expect(pairsLines(run(txs))[0]!.lotQuantity).toBeUndefined();
  });

  it('shows per-currency totals only when no rate is known', () => {
    const r = run(mixed(), {}, null);
    expect(r.byCurrency).toHaveLength(2);
    expect(r.converted).toEqual([]);
  });

  it('flattens to lines: buy, its sells, open; unmatched; subtotal; then grand totals', () => {
    const txs = [
      ...mixed(),
      mkTx({ type: 'BUY', accountId: 2, tradeDate: '2026-02-01', securityId: 1, quantity: 3, price: 10 }),
      mkTx({ type: 'SELL', accountId: 2, tradeDate: '2026-02-02', securityId: 1, quantity: 1, price: 11 }),
    ];
    const lines = pairsLines(run(txs, {}, 4));
    expect(lines.map((l) => l.kind)).toEqual([
      // Alpha/S: lot 1 sold; lot 2 partly sold, 2 open
      'buy', 'sell', 'buy', 'sell', 'open', 'subtotal',
      // Beta/S: older lot first, the sell split across both lots
      'buy', 'sell', 'buy', 'sell', 'open', 'subtotal',
      // Beta/TEVA
      'buy', 'sell', 'subtotal',
      'total', 'total', 'converted', 'converted',
    ]);
    expect(lines.slice(0, 5).map((l) => l.blockIndex)).toEqual([0, 0, 1, 1, 1]);
  });
});

describe('column order', () => {
  it('repairs a stored order', () => {
    expect(normaliseColumnOrder(undefined)).toEqual([...PAIRS_COLUMNS]);
    const fixed = normaliseColumnOrder(['date', 'bogus', 'date', 'kind']);
    expect(fixed.slice(0, 2)).toEqual(['date', 'kind']);
    expect(fixed).toHaveLength(PAIRS_COLUMNS.length);
    // an order of the older, unmerged columns
    expect(normaliseColumnOrder(['price', 'cost', 'date'])).toEqual([...PAIRS_COLUMNS]);
  });
  it('moves a column to the drop target', () => {
    expect(moveColumn(['kind', 'price', 'date'], 'date', 'kind')).toEqual(['date', 'kind', 'price']);
    expect(moveColumn(['kind', 'price', 'date'], 'kind', 'date')).toEqual(['price', 'date', 'kind']);
  });
});

describe('pairs export', () => {
  beforeEach(() => resetIds());

  function sheetFor(order = normaliseColumnOrder(['date', 'kind', 'quantity', 'price', 'profitLoss'])) {
    const report = run(scenario().concat(mkTx({ type: 'BUY', tradeDate: '2026-02-01', securityId: 1, quantity: 2, price: 8 })), {}, 4);
    const input: PairsExportInput = {
      name: 'pairs',
      rtl: true,
      lines: pairsLines(report),
      order,
      headers: Object.fromEntries([...PAIRS_EXPORT_ONLY, ...PAIRS_COLUMNS].map((c) => [c, c])) as PairsExportInput['headers'],
      kindLabel: (l) => l.kind,
      accountName: (id) => accountMap.get(id)!.name,
      securityLabel: (id) => securities.get(id)!.ticker,
      currencyLabel: (l) => l.currency!,
      unitOf: (id) => securities.get(id)!.currency,
      rateNote: 'rate 1$ = 4 ₪ (01/12/2026)',
    };
    return pairsExportSheet(input);
  }

  it('keeps the grouping, the on-screen column order and real numbers', () => {
    const sheet = sheetFor();
    expect(sheet.columns.slice(0, 8).map((c) => c.header)).toEqual(['account', 'security', 'currency', 'date', 'kind', 'quantity', 'price', 'profitLoss']);
    expect(sheet.rows.map((r) => r[4])).toEqual(['buy', '    sell', 'buy', '    sell', 'buy', '    open', 'subtotal']);
    expect(sheet.rows[1]!.slice(0, 8)).toEqual(['Beta', 'S', 'USD', { date: '2026-01-03' }, '    sell', 10, 7, 20]);
    // subtotal: 25.00 realised + 2 × (12 − 8) unrealised
    expect(sheet.rows[6]![7]).toBe(33);
    expect(sheet.totals!.map((r) => r[4])).toEqual(['total', 'converted', 'converted', null]);
    // the rate used for the converted totals, in the first column of the last row
    expect(sheet.totals!.at(-1)![0]).toBe('rate 1$ = 4 ₪ (01/12/2026)');
    // sells and the open row are outlined under their buy row
    expect(sheet.rowLevels).toEqual([0, 1, 0, 1, 0, 1, 0]);
  });

  it('writes a workbook with the rows in that order', () => {
    const wb = read(workbookBytes([sheetFor()]), { cellDates: false });
    const ws = wb.Sheets.pairs!;
    expect(ws.E2?.v).toBe('buy');
    expect(ws.E3?.v).toBe('    sell');
    expect(ws.D2).toMatchObject({ t: 'n', v: 46023 }); // 2026-01-01
    expect(ws.H8).toMatchObject({ t: 'n', v: 33 });
  });
});
