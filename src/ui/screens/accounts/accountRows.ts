// Figures per account for Account Management (spec §9.9). All arithmetic stays in /domain.
import { ZERO, type CurrencyPair, type Decimal } from '../../../domain/money';
import { accountTotalUsd, computePortfolio } from '../../../domain/portfolio';
import type { AccountRow, AppData } from '../../../services/appData';

export interface AccountListRow {
  account: AccountRow;
  cash: CurrencyPair;
  /** USD cash + ILS cash ÷ rate; null without a rate. */
  totalUsd: Decimal | null;
  /** Market value of the account's priced holdings, in USD; null without a rate. */
  holdingsValueUsd: Decimal | null;
  /** Securities with a position (matches My Portfolio). */
  securitiesHeld: number;
}

export function buildAccountRows(data: AppData): AccountListRow[] {
  const rate = data.rate?.rate ?? null;
  return data.accounts.map((account) => {
    const cash = data.cash.get(account.id) ?? { ILS: ZERO, USD: ZERO };
    const held = data.holdings.filter((h) => h.accountId === account.id && !h.quantity.isZero());
    const holdingsValueUsd =
      rate === null
        ? null
        : computePortfolio({
            holdings: held,
            securities: data.securityMap,
            cash: data.cash,
            scope: new Set([account.id]),
            rate,
          }).totals.inUsd.value;
    return {
      account,
      cash,
      totalUsd: rate === null ? null : accountTotalUsd(cash, rate),
      holdingsValueUsd,
      securitiesHeld: new Set(held.map((h) => h.securityId)).size,
    };
  });
}
