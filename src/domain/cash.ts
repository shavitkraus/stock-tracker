// Cash per account and currency (spec §8.1), including option premiums (SPEC_ADDENDUM §D).
import { compareChrono, type ChronoKey } from './chrono';
import { dec, moneyCurrencyOf, toMoney, zeroPair, ZERO, type CurrencyPair, type Decimal } from './money';
import { optionCloseCash, optionOpenCash } from './options';
import type { Currency, OptionPosition, QuoteUnit, Security, Tx } from './types';

export type SecurityUnits = ReadonlyMap<number, Pick<Security, 'currency'>>;

/** Money currency of a transaction: derived from the security for security actions (spec §5). */
export function txMoneyCurrency(tx: Tx, securities: SecurityUnits): Currency | null {
  if ((tx.type === 'BUY' || tx.type === 'SELL') && tx.securityId !== null) {
    const unit = securities.get(tx.securityId)?.currency;
    if (unit) return moneyCurrencyOf(unit);
  }
  return tx.currency;
}

function quoteUnitOf(tx: Tx, securities: SecurityUnits): QuoteUnit {
  return (tx.securityId !== null ? securities.get(tx.securityId)?.currency : undefined) ?? 'USD';
}

/** Gross value of a BUY/SELL in money: quantity × price (fees excluded). */
export function grossOf(tx: Tx, securities: SecurityUnits): Decimal {
  return dec(tx.quantity).times(toMoney(tx.price, quoteUnitOf(tx, securities)));
}

/** Signed cash effect of one transaction, per currency. ACCOUNT_RESET is handled by computeCash. */
export function txCashEffect(tx: Tx, securities: SecurityUnits): CurrencyPair {
  const effect = zeroPair();
  const currency = txMoneyCurrency(tx, securities);
  const fees = dec(tx.commission).plus(tx.otherFee);
  switch (tx.type) {
    case 'DEPOSIT':
    case 'DIVIDEND':
      if (currency) effect[currency] = dec(tx.amount);
      break;
    case 'WITHDRAWAL':
    case 'TAX':
    case 'FEE':
      if (currency) effect[currency] = dec(tx.amount).neg();
      break;
    case 'BUY':
      if (currency && !tx.isOpening) effect[currency] = grossOf(tx, securities).plus(fees).neg();
      break;
    case 'SELL':
      if (currency) effect[currency] = grossOf(tx, securities).minus(fees);
      break;
    case 'FX_CONVERSION':
      if (tx.fxFromCurrency && tx.fxToCurrency) {
        effect[tx.fxFromCurrency] = effect[tx.fxFromCurrency].minus(dec(tx.fxFromAmount));
        effect[tx.fxToCurrency] = effect[tx.fxToCurrency].plus(dec(tx.fxToAmount));
      }
      break;
    case 'STOP_LOSS':
    case 'TRAILING_STOP_LOSS':
    case 'ACCOUNT_RESET':
      break;
  }
  return effect;
}

interface CashEvent {
  key: ChronoKey;
  /** 0 = transaction, 1 = option event: breaks ties at the same date and time. */
  source: 0 | 1;
  reset?: { ILS: Decimal; USD: Decimal };
  effect: CurrencyPair;
}

function compareEvents(a: CashEvent, b: CashEvent): number {
  const byTime = compareChrono({ ...a.key, seq: 0 }, { ...b.key, seq: 0 });
  if (byTime !== 0) return byTime;
  if (a.source !== b.source) return a.source - b.source;
  return a.key.seq - b.key.seq;
}

function eventsFor(txs: readonly Tx[], options: readonly OptionPosition[], securities: SecurityUnits): CashEvent[] {
  const events: CashEvent[] = [];
  for (const tx of txs) {
    const key = { date: tx.tradeDate, time: tx.tradeTime, seq: tx.id };
    if (tx.type === 'ACCOUNT_RESET') {
      events.push({ key, source: 0, effect: zeroPair(), reset: { ILS: dec(tx.resetCashIls), USD: dec(tx.resetCashUsd) } });
    } else {
      events.push({ key, source: 0, effect: txCashEffect(tx, securities) });
    }
  }
  for (const o of options) {
    events.push({
      key: { date: o.openDate, time: o.openTime, seq: o.id },
      source: 1,
      effect: { ILS: ZERO, USD: optionOpenCash(o) },
    });
    const close = optionCloseCash(o);
    if (close !== null && o.closeDate !== null) {
      events.push({ key: { date: o.closeDate, time: o.closeTime, seq: o.id }, source: 1, effect: { ILS: ZERO, USD: close } });
    }
  }
  return events.sort(compareEvents);
}

/**
 * Cash balances of one account: from zero, or from its latest ACCOUNT_RESET onwards
 * (only events after the reset apply). Unrounded; round for display or storage.
 */
export function computeAccountCash(
  txs: readonly Tx[],
  options: readonly OptionPosition[],
  securities: SecurityUnits,
): CurrencyPair {
  const events = eventsFor(txs, options, securities);
  let start = 0;
  let balance = zeroPair();
  for (let i = events.length - 1; i >= 0; i--) {
    const reset = events[i]!.reset;
    if (reset) {
      balance = { ...reset };
      start = i + 1;
      break;
    }
  }
  for (const event of events.slice(start)) {
    balance = { ILS: balance.ILS.plus(event.effect.ILS), USD: balance.USD.plus(event.effect.USD) };
  }
  return balance;
}

/** Cash for every account present in the inputs. */
export function computeCash(
  txs: readonly Tx[],
  options: readonly OptionPosition[],
  securities: SecurityUnits,
): Map<number, CurrencyPair> {
  const byAccount = new Map<number, { txs: Tx[]; options: OptionPosition[] }>();
  const bucket = (id: number) => {
    let b = byAccount.get(id);
    if (!b) byAccount.set(id, (b = { txs: [], options: [] }));
    return b;
  };
  for (const tx of txs) bucket(tx.accountId).txs.push(tx);
  for (const o of options) bucket(o.accountId).options.push(o);
  const result = new Map<number, CurrencyPair>();
  for (const [id, b] of byAccount) result.set(id, computeAccountCash(b.txs, b.options, securities));
  return result;
}
