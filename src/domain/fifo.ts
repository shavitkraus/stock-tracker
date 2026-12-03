// FIFO lot matching for reports (spec §8.7). Portfolio screens use the moving average instead.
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
  /** Null when the cost is zero or negative. */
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

export interface FifoResult {
  matches: FifoMatch[];
  openLots: OpenLot[];
  /** Sells that found no lot to match (history incomplete); quantity left unmatched. */
  unmatchedSells: { txId: number; quantity: Decimal }[];
}

interface Lot {
  tx: Tx;
  remaining: Decimal;
}

const feesOf = (tx: Tx) => dec(tx.commission).plus(tx.otherFee);

export function fifoMatch(txs: readonly Tx[], units: ReadonlyMap<number, { currency: QuoteUnit }>): FifoResult {
  const result: FifoResult = { matches: [], openLots: [], unmatchedSells: [] };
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

    for (const tx of sortChrono(trades)) {
      if (tx.type === 'BUY') {
        lots.push({ tx, remaining: dec(tx.quantity) });
        continue;
      }
      let toSell = dec(tx.quantity);
      const sellQty = dec(tx.quantity);
      while (toSell.gt(0) && lots.length > 0) {
        const lot = lots[0]!;
        const qty = minOf(lot.remaining, toSell);
        const cost = toMoney(qty.times(dec(lot.tx.price)), unit);
        const proceeds = toMoney(qty.times(dec(tx.price)), unit);
        const buyFees = feesOf(lot.tx).times(qty).div(dec(lot.tx.quantity));
        const sellFees = feesOf(tx).times(qty).div(sellQty);
        const profitLoss = proceeds.minus(cost);
        result.matches.push({
          accountId: tx.accountId,
          securityId,
          moneyCurrency,
          buyTxId: lot.tx.id,
          buyDate: lot.tx.tradeDate,
          buyPrice: lot.tx.price ?? 0,
          sellTxId: tx.id,
          sellDate: tx.tradeDate,
          sellPrice: tx.price ?? 0,
          quantity: qty,
          cost,
          proceeds,
          profitLoss,
          profitLossPct: cost.gt(0) ? profitLoss.div(cost).times(100) : null,
          buyFees,
          sellFees,
          netProfitLoss: profitLoss.minus(buyFees).minus(sellFees),
        });
        lot.remaining = lot.remaining.minus(qty);
        toSell = toSell.minus(qty);
        if (lot.remaining.isZero()) lots.shift();
      }
      if (toSell.gt(0)) result.unmatchedSells.push({ txId: tx.id, quantity: toSell });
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
