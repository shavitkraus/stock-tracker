// FIFO lot matching for reports (spec §8.7). Portfolio screens use the moving average instead.
// Short sales (SPEC_ADDENDUM §N): what a short SELL sells beyond the holding opens a short lot; a
// later BUY first closes the oldest short lots and only then opens a lot of its own.
import { sortChrono } from './chrono';
import { dec, moneyCurrencyOf, toMoney, ZERO, type Decimal } from './money';
import type { Currency, QuoteUnit, Tx } from './types';

export interface FifoMatch {
  accountId: number;
  securityId: number;
  moneyCurrency: Currency;
  buyTxId: number;
  buyDate: string;
  /** Prices in the quote unit. */
  buyPrice: number;
  sellTxId: number;
  sellDate: string;
  sellPrice: number;
  quantity: Decimal;
  /** Money amounts. */
  cost: Decimal;
  proceeds: Decimal;
  profitLoss: Decimal;
  /** A short sale bought back: the sale opened it and the purchase realised the result. */
  short: boolean;
  /** Of the opening amount (cost; proceeds for a short sale). Null when it is zero or negative. */
  profitLossPct: Decimal | null;
  /** Fees allocated pro rata by quantity. */
  buyFees: Decimal;
  sellFees: Decimal;
  netProfitLoss: Decimal;
}

export interface OpenLot {
  accountId: number;
  securityId: number;
  moneyCurrency: Currency;
  buyTxId: number;
  buyDate: string;
  buyPrice: number;
  isOpening: boolean;
  remaining: Decimal;
  cost: Decimal;
  buyFees: Decimal;
}

/** Units sold short and not bought back yet. */
export interface OpenShort {
  accountId: number;
  securityId: number;
  moneyCurrency: Currency;
  sellTxId: number;
  sellDate: string;
  sellPrice: number;
  remaining: Decimal;
  proceeds: Decimal;
  sellFees: Decimal;
}

/** The transaction that realised a match: the sale, or the purchase that closed a short sale. */
export const closingTxId = (m: FifoMatch): number => (m.short ? m.buyTxId : m.sellTxId);
export const closingDate = (m: FifoMatch): string => (m.short ? m.buyDate : m.sellDate);
/** The amount the position was opened with: the base of its P/L %. */
export const openingAmount = (m: FifoMatch): Decimal => (m.short ? m.proceeds : m.cost);

export interface FifoResult {
  matches: FifoMatch[];
  openLots: OpenLot[];
  openShorts: OpenShort[];
  /** Sells that found no lot to match (history incomplete); quantity left unmatched. */
  unmatchedSells: { txId: number; quantity: Decimal }[];
}

interface Lot {
  tx: Tx;
  remaining: Decimal;
}

const feesOf = (tx: Tx) => dec(tx.commission).plus(tx.otherFee);

export function fifoMatch(txs: readonly Tx[], units: ReadonlyMap<number, { currency: QuoteUnit }>): FifoResult {
  const result: FifoResult = { matches: [], openLots: [], openShorts: [], unmatchedSells: [] };
  const groups = new Map<string, Tx[]>();
  for (const tx of txs) {
    if ((tx.type !== 'BUY' && tx.type !== 'SELL') || tx.securityId === null) continue;
    const key = `${tx.accountId}:${tx.securityId}`;
    let list = groups.get(key);
    if (!list) groups.set(key, (list = []));
    list.push(tx);
  }

  for (const trades of groups.values()) {
    const securityId = trades[0]!.securityId!;
    const unit = units.get(securityId)?.currency ?? 'USD';
    const moneyCurrency = moneyCurrencyOf(unit);
    const lots: Lot[] = [];
    const shorts: Lot[] = [];

    const match = (buy: Tx, sell: Tx, qty: Decimal, short: boolean) => {
      const cost = toMoney(qty.times(dec(buy.price)), unit);
      const proceeds = toMoney(qty.times(dec(sell.price)), unit);
      const buyFees = feesOf(buy).times(qty).div(dec(buy.quantity));
      const sellFees = feesOf(sell).times(qty).div(dec(sell.quantity));
      const profitLoss = proceeds.minus(cost);
      const opened = short ? proceeds : cost;
      result.matches.push({
        accountId: sell.accountId,
        securityId,
        moneyCurrency,
        buyTxId: buy.id,
        buyDate: buy.tradeDate,
        buyPrice: buy.price ?? 0,
        sellTxId: sell.id,
        sellDate: sell.tradeDate,
        sellPrice: sell.price ?? 0,
        quantity: qty,
        cost,
        proceeds,
        profitLoss,
        short,
        profitLossPct: opened.gt(0) ? profitLoss.div(opened).times(100) : null,
        buyFees,
        sellFees,
        netProfitLoss: profitLoss.minus(buyFees).minus(sellFees),
      });
    };

    for (const tx of sortChrono(trades)) {
      const buy = tx.type === 'BUY';
      const against = buy ? shorts : lots;
      let left = dec(tx.quantity);
      while (left.gt(0) && against.length > 0) {
        const lot = against[0]!;
        const qty = minOf(lot.remaining, left);
        if (buy) match(tx, lot.tx, qty, true);
        else match(lot.tx, tx, qty, false);
        lot.remaining = lot.remaining.minus(qty);
        left = left.minus(qty);
        if (lot.remaining.isZero()) against.shift();
      }
      if (buy) {
        // A purchase that only closed short sales leaves no lot.
        if (left.gt(0) || dec(tx.quantity).isZero()) lots.push({ tx, remaining: left });
      } else if (left.gt(0)) {
        if (tx.isShort) shorts.push({ tx, remaining: left });
        else result.unmatchedSells.push({ txId: tx.id, quantity: left });
      }
    }

    for (const lot of shorts) {
      result.openShorts.push({
        accountId: lot.tx.accountId,
        securityId,
        moneyCurrency,
        sellTxId: lot.tx.id,
        sellDate: lot.tx.tradeDate,
        sellPrice: lot.tx.price ?? 0,
        remaining: lot.remaining,
        proceeds: toMoney(lot.remaining.times(dec(lot.tx.price)), unit),
        sellFees: feesOf(lot.tx).times(lot.remaining).div(dec(lot.tx.quantity)),
      });
    }
    for (const lot of lots) {
      result.openLots.push({
        accountId: lot.tx.accountId,
        securityId,
        moneyCurrency,
        buyTxId: lot.tx.id,
        buyDate: lot.tx.tradeDate,
        buyPrice: lot.tx.price ?? 0,
        isOpening: lot.tx.isOpening,
        remaining: lot.remaining,
        cost: toMoney(lot.remaining.times(dec(lot.tx.price)), unit),
        buyFees: feesOf(lot.tx).times(lot.remaining).div(dec(lot.tx.quantity)),
      });
    }
  }
  return result;
}

function minOf(a: Decimal, b: Decimal): Decimal {
  return a.lt(b) ? a : b;
}

/** Sum of a field over matches, per money currency. */
export function sumMatches(matches: readonly FifoMatch[], field: 'cost' | 'proceeds' | 'profitLoss' | 'netProfitLoss') {
  const sum = { ILS: ZERO, USD: ZERO };
  for (const m of matches) sum[m.moneyCurrency] = sum[m.moneyCurrency].plus(m[field]);
  return sum;
}
