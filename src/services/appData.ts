// One read model for the screens: every table the UI shows, plus holdings and cash from the
// domain engine. The database is small (one owner), so screens share this snapshot and the
// UI refreshes it after every write.
import { computeCash } from '../domain/cash';
import { computeHoldings, type Holding } from '../domain/holdings';
import type { AccountFees } from '../domain/fees';
import type { CurrencyPair } from '../domain/money';
import type { EffectiveRate } from '../domain/fx';
import type { OptionPosition, OptionStrategy, Security, Task, WatchItem } from '../domain/types';
import type { SqlRunner } from '../db/client';
import type { Row } from '../db/protocol';
import { loadOptions, loadTransactions } from '../db/repositories/read';
import { securityFromRow, type TxRecord } from '../db/repositories/rows';
import { loadAccountFees } from './accounts';
import type { ServiceEnv } from './core';
import { getEffectiveRate } from './fx';
import { loadStrategies } from './options';
import { loadTasks } from './tasks';
import { loadWatchlist } from './watchlist';

export interface AccountRow {
  id: number;
  name: string;
  tradingPlatform: string | null;
  accountNumber: string | null;
  userNumber: string | null;
  color: string;
  isActive: boolean;
  notes: string | null;
}

export type SecurityType = 'STOCK' | 'ETF' | 'BOND' | 'FUND' | 'OTHER';

export interface SecurityRow extends Security {
  securityType: SecurityType;
  industry: string | null;
  referenceNo: string | null;
  priceUpdatedAt: string | null;
  priceSource: 'AUTO' | 'MANUAL' | null;
  priceStatus: 'OK' | 'FAILED' | 'NEVER';
  priceError: string | null;
  notes: string | null;
}

export interface AppData {
  /** Sorted by name. */
  accounts: AccountRow[];
  accountMap: Map<number, AccountRow>;
  /** Default fee sets per account id (accounts without any are missing). */
  accountFees: Map<number, AccountFees>;
  /** Sorted by name. */
  securities: SecurityRow[];
  securityMap: Map<number, SecurityRow>;
  /** Chronological (date, time, id). */
  transactions: TxRecord[];
  options: OptionPosition[];
  /** Sorted by name. */
  strategies: OptionStrategy[];
  strategyMap: Map<number, OptionStrategy>;
  /** Every task (open, done, cancelled), by due date. */
  tasks: Task[];
  /** Newest first. */
  watchlist: WatchItem[];
  /** Current holdings of every account; a short position has a negative quantity. */
  holdings: Holding[];
  /** Cash per account. */
  cash: Map<number, CurrencyPair>;
  /** The USD/ILS rate to use now, or null when none is known yet. */
  rate: EffectiveRate | null;
}

const str = (v: unknown): string | null => (v === null || v === undefined || v === '' ? null : String(v));

export function accountRowFrom(r: Row): AccountRow {
  return {
    id: Number(r.id),
    name: String(r.name),
    tradingPlatform: str(r.trading_platform),
    accountNumber: str(r.account_number),
    userNumber: str(r.user_number),
    color: String(r.color ?? '#3b82f6'),
    isActive: Number(r.is_active) === 1,
    notes: str(r.notes),
  };
}

export function securityRowFrom(r: Row): SecurityRow {
  return {
    ...securityFromRow(r),
    securityType: String(r.security_type) as SecurityType,
    industry: str(r.industry),
    referenceNo: str(r.reference_no),
    priceUpdatedAt: str(r.price_updated_at),
    priceSource: str(r.price_source) as SecurityRow['priceSource'],
    priceStatus: (str(r.price_status) ?? 'NEVER') as SecurityRow['priceStatus'],
    priceError: str(r.price_error),
    notes: str(r.notes),
  };
}

export async function loadAccountRows(r: SqlRunner): Promise<AccountRow[]> {
  return (await r.exec('SELECT * FROM accounts ORDER BY name COLLATE NOCASE')).map(accountRowFrom);
}

export async function loadSecurityRows(r: SqlRunner): Promise<SecurityRow[]> {
  return (await r.exec('SELECT * FROM securities ORDER BY name COLLATE NOCASE')).map(securityRowFrom);
}

export async function loadAppData(env: ServiceEnv): Promise<AppData> {
  const { accounts, accountFees, securities, transactions, options, strategies, tasks, watchlist } = await env.db.transaction(async (tx) => ({
    accounts: await loadAccountRows(tx),
    accountFees: await loadAccountFees(tx),
    securities: await loadSecurityRows(tx),
    transactions: await loadTransactions(tx),
    options: await loadOptions(tx),
    strategies: await loadStrategies(tx),
    tasks: await loadTasks(tx),
    watchlist: await loadWatchlist(tx),
  }));
  const securityMap = new Map(securities.map((s) => [s.id, s]));
  const rate = await getEffectiveRate(env);
  return {
    accounts,
    accountMap: new Map(accounts.map((a) => [a.id, a])),
    accountFees,
    securities,
    securityMap,
    transactions,
    options,
    strategies,
    strategyMap: new Map(strategies.map((s) => [s.id, s])),
    tasks,
    watchlist,
    holdings: [...computeHoldings(transactions).values()],
    cash: computeCash(transactions, options, securityMap),
    rate,
  };
}
