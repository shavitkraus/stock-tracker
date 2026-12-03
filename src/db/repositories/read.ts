// Read queries used by the services and screens.
import type { Account, OptionPosition, Security } from '../../domain/types';
import type { SqlRunner } from '../client';
import { accountFromRow, optionFromRow, securityFromRow, txFromRow, type TxRecord } from './rows';

export async function loadTransactions(r: SqlRunner, accountIds?: readonly number[]): Promise<TxRecord[]> {
  if (accountIds && accountIds.length === 0) return [];
  const where = accountIds ? `WHERE account_id IN (${accountIds.map(() => '?').join(',')})` : '';
  const rows = await r.exec(`SELECT * FROM transactions ${where} ORDER BY trade_date, trade_time, id`, accountIds ? [...accountIds] : []);
  return rows.map(txFromRow);
}

export async function loadTransaction(r: SqlRunner, id: number): Promise<TxRecord | undefined> {
  const row = (await r.exec('SELECT * FROM transactions WHERE id = ?', [id]))[0];
  return row ? txFromRow(row) : undefined;
}

export async function loadOptions(r: SqlRunner, accountIds?: readonly number[]): Promise<OptionPosition[]> {
  if (accountIds && accountIds.length === 0) return [];
  const where = accountIds ? `WHERE account_id IN (${accountIds.map(() => '?').join(',')})` : '';
  return (await r.exec(`SELECT * FROM options ${where} ORDER BY open_date, id`, accountIds ? [...accountIds] : [])).map(
    optionFromRow,
  );
}

export async function loadSecurities(r: SqlRunner): Promise<Map<number, Security>> {
  const rows = await r.exec('SELECT * FROM securities');
  return new Map(rows.map((row) => [Number(row.id), securityFromRow(row)]));
}

export async function loadSecurity(r: SqlRunner, id: number): Promise<Security | undefined> {
  const row = (await r.exec('SELECT * FROM securities WHERE id = ?', [id]))[0];
  return row ? securityFromRow(row) : undefined;
}

export async function loadAccounts(r: SqlRunner): Promise<Account[]> {
  return (await r.exec('SELECT * FROM accounts ORDER BY name')).map(accountFromRow);
}

export async function loadActiveOrders(r: SqlRunner, accountId: number, securityId: number): Promise<TxRecord[]> {
  const rows = await r.exec(
    `SELECT * FROM transactions
     WHERE account_id = ? AND security_id = ? AND type IN ('STOP_LOSS','TRAILING_STOP_LOSS') AND order_status = 'ACTIVE'
     ORDER BY order_expiry_date, id`,
    [accountId, securityId],
  );
  return rows.map(txFromRow);
}
