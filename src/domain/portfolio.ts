// Per-holding figures and totals (spec §8.3, §8.4). Dashboard and My Portfolio both use these.
import { pairTotal } from './fx';
import { computeHoldings, type Holding } from './holdings';
import { moneyCurrencyOf, toMoney, zeroPair, type CurrencyPair, type Decimal } from './money';
import type { Account, AccountFilter, Currency, Security } from './types';

/** "ALL" = active accounts only; an explicit account counts even when inactive. */
export function accountsInScope(accounts: readonly Account[], filter: AccountFilter): Set<number> {
  if (filter === 'ALL') return new Set(accounts.filter((a) => a.isActive).map((a) => a.id));
  return new Set(accounts.some((a) => a.id === filter) ? [filter] : []);
}

export interface HoldingRow extends Holding {
  security: Security;
  moneyCurrency: Currency;
  /** avg cost × quantity, in money; negative for a short position (the money received). */
  purchaseCost: Decimal;
  /** Null when the security has no current price. */
  marketValue: Decimal | null;
  profitLoss: Decimal | null;
  profitLossPct: Decimal | null;
  /** Share of the scope's total holdings value, short positions counted by their size; negative for a short position, null without a price. */
  pctOfPortfolio: Decimal | null;
}

export interface PortfolioTotals {
  /** Per money currency, before conversion. */
  cost: CurrencyPair;
  value: CurrencyPair;
  profitLoss: CurrencyPair;
  cash: CurrencyPair;
  /** Converted totals in each currency. */
  inIls: { cost: Decimal; value: Decimal; profitLoss: Decimal; cash: Decimal; portfolio: Decimal };
  inUsd: { cost: Decimal; value: Decimal; profitLoss: Decimal; cash: Decimal; portfolio: Decimal };
  /** Total P/L ÷ what the priced holdings were opened with (a short sale: its proceeds) × 100; null when nothing is priced. */
  profitLossPct: Decimal | null;
  /** Holdings left out of value and P/L because they have no current price. */
  unpricedCount: number;
}

export interface PortfolioInput {
  holdings: readonly Holding[];
  securities: ReadonlyMap<number, Security>;
  /** Cash per account (from computeCash). */
  cash: ReadonlyMap<number, CurrencyPair>;
  scope: ReadonlySet<number>;
  /** ILS per USD. */
  rate: Decimal;
}

function add(pair: CurrencyPair, currency: Currency, amount: Decimal): void {
  pair[currency] = pair[currency].plus(amount);
}

/**
 * Holding rows and totals for the accounts in scope. Cash and totals depend only on the
 * scope, never on a search box: screens filter `rows` for display, not the input (spec §8.4).
 */
export function computePortfolio(input: PortfolioInput): { rows: HoldingRow[]; totals: PortfolioTotals } {
  const cost = zeroPair();
  const value = zeroPair();
  const costOfPriced = zeroPair();
  // The same, with short positions counted by their size: the base of the total P/L %.
  const openedOfPriced = zeroPair();
  const size = zeroPair();
  const cash = zeroPair();
  let unpricedCount = 0;

  const base = input.holdings
    .filter((h) => input.scope.has(h.accountId))
    .map((h) => {
      const security = input.securities.get(h.securityId);
      if (!security) throw new Error(`Unknown security ${h.securityId}`);
      const money = moneyCurrencyOf(security.currency);
      const purchaseCost = toMoney(h.avgCost.times(h.quantity), security.currency);
      add(cost, money, purchaseCost);
      let marketValue: Decimal | null = null;
      if (security.currentPrice !== null) {
        marketValue = toMoney(h.quantity.times(security.currentPrice), security.currency);
        add(value, money, marketValue);
        add(size, money, marketValue.abs());
        add(costOfPriced, money, purchaseCost);
        add(openedOfPriced, money, h.quantity.lt(0) ? purchaseCost.neg() : purchaseCost);
      } else {
        unpricedCount++;
      }
      const profitLoss = marketValue === null ? null : marketValue.minus(purchaseCost);
      // (current − average) ÷ average (spec §19.2), reversed for a short position, which gains when
      // the price falls; undefined for a zero or negative average.
      const profitLossPct =
        security.currentPrice === null || h.avgCost.lte(0)
          ? null
          : h.avgCost.neg().plus(security.currentPrice).div(h.avgCost).times(h.quantity.lt(0) ? -100 : 100);
      return { ...h, security, moneyCurrency: money, purchaseCost, marketValue, profitLoss, profitLossPct };
    });

  for (const id of input.scope) {
    const c = input.cash.get(id);
    if (c) {
      cash.ILS = cash.ILS.plus(c.ILS);
      cash.USD = cash.USD.plus(c.USD);
    }
  }

  const totalValueUsd = pairTotal(size, 'USD', input.rate);
  const rows: HoldingRow[] = base.map((r) => ({
    ...r,
    pctOfPortfolio:
      r.marketValue === null || totalValueUsd.isZero()
        ? null
        : pairTotal({ ...zeroPair(), [r.moneyCurrency]: r.marketValue }, 'USD', input.rate)
            .div(totalValueUsd)
            .times(100),
  }));

  const profitLoss = { ILS: value.ILS.minus(costOfPriced.ILS), USD: value.USD.minus(costOfPriced.USD) };
  const inCurrency = (to: Currency) => {
    const v = pairTotal(value, to, input.rate);
    const c = pairTotal(cash, to, input.rate);
    return {
      cost: pairTotal(cost, to, input.rate),
      value: v,
      profitLoss: pairTotal(profitLoss, to, input.rate),
      cash: c,
      portfolio: v.plus(c),
    };
  };
  const pricedCostUsd = pairTotal(openedOfPriced, 'USD', input.rate);
  const inUsd = inCurrency('USD');

  return {
    rows,
    totals: {
      cost,
      value,
      profitLoss,
      cash,
      inIls: inCurrency('ILS'),
      inUsd,
      profitLossPct: pricedCostUsd.isZero() ? null : inUsd.profitLoss.div(pricedCostUsd).times(100),
      unpricedCount,
    },
  };
}

/** Convenience: holdings from transactions, as an array. */
export function holdingsList(txs: Parameters<typeof computeHoldings>[0]): Holding[] {
  return [...computeHoldings(txs).values()];
}

/** Account Management "total in USD" = USD cash + ILS cash ÷ rate (cash only, spec §8.4 / §19.4). */
export function accountTotalUsd(cash: CurrencyPair, rate: Decimal): Decimal {
  return pairTotal(cash, 'USD', rate);
}
