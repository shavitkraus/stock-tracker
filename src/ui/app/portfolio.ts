// The one portfolio computation behind My Portfolio and the Dashboard (spec §8.4, §20.15): both
// screens call this with the global account filter, so cash and totals are identical. It never
// depends on a screen's search box.
import { useMemo } from 'react';
import { computePortfolio, accountsInScope, type HoldingRow, type PortfolioTotals } from '../../domain/portfolio';
import type { EffectiveRate } from '../../domain/fx';
import { dec } from '../../domain/money';
import type { AccountFilter } from '../../domain/types';
import type { AppData } from '../../services/appData';
import { useAppData } from './env';
import { useUi } from './uiStore';

export interface PortfolioView {
  filter: AccountFilter;
  scope: Set<number>;
  rows: HoldingRow[];
  totals: PortfolioTotals;
  rate: EffectiveRate | null;
  /** No USD/ILS rate is known yet: converted figures and "% of portfolio" are not meaningful. */
  rateMissing: boolean;
}

export function portfolioView(data: AppData, filter: AccountFilter): PortfolioView {
  const scope = accountsInScope(data.accounts, filter);
  const rate = data.rate;
  const { rows, totals } = computePortfolio({
    holdings: data.holdings,
    securities: data.securityMap,
    cash: data.cash,
    scope,
    // Without any rate, per-currency figures are still right; converted ones are hidden by the UI.
    rate: rate?.rate ?? dec(1),
  });
  return { filter, scope, rows, totals, rate, rateMissing: rate === null };
}

/** Portfolio for the global account filter. */
export function usePortfolio(): PortfolioView | undefined {
  const data = useAppData();
  const filter = useUi((s) => s.accountFilter);
  return useMemo(() => (data ? portfolioView(data, filter) : undefined), [data, filter]);
}
