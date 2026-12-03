// Derived caches (holdings_cache, cash_cache): rebuilt after every affecting write and on demand.
import { computeCash } from '../domain/cash';
import { computeHoldings } from '../domain/holdings';
import { roundMoney, store6, toMoney } from '../domain/money';
import type { SqlRunner } from '../db/client';
import { loadOptions, loadSecurities, loadTransactions } from '../db/repositories/read';

/** Recomputes the caches of the given accounts (all accounts when omitted). */
export async function rebuildDerived(tx: SqlRunner, accountIds?: readonly number[]): Promise<void> {
  const ids =
    accountIds ?? (await tx.exec('SELECT id FROM accounts')).map((r) => Number(r.id));
  if (ids.length === 0) return;
  const unique = [...new Set(ids)];
  const placeholders = unique.map(() => '?').join(',');

  const [txs, options, securities] = await Promise.all([
    loadTransactions(tx, unique),
    loadOptions(tx, unique),
    loadSecurities(tx),
  ]);
  const holdings = computeHoldings(txs);
  const cash = computeCash(txs, options, securities);

  await tx.exec(`DELETE FROM holdings_cache WHERE account_id IN (${placeholders})`, unique);
  await tx.exec(`DELETE FROM cash_cache WHERE account_id IN (${placeholders})`, unique);
  for (const h of holdings.values()) {
    const unit = securities.get(h.securityId)?.currency ?? 'USD';
    await tx.exec(
      'INSERT INTO holdings_cache (account_id, security_id, quantity, avg_cost, purchase_cost, first_entry_date) VALUES (?, ?, ?, ?, ?, ?)',
      [
        h.accountId,
        h.securityId,
        store6(h.quantity),
        store6(h.avgCost),
        roundMoney(toMoney(h.avgCost.times(h.quantity), unit)).toNumber(),
        h.firstEntryDate,
      ],
    );
  }
  for (const id of unique) {
    const c = cash.get(id);
    const exists = (await tx.exec('SELECT 1 FROM accounts WHERE id = ?', [id])).length > 0;
    if (!exists) continue;
    for (const currency of ['ILS', 'USD'] as const) {
      await tx.exec('INSERT INTO cash_cache (account_id, currency, balance) VALUES (?, ?, ?)', [
        id,
        currency,
        c ? roundMoney(c[currency]).toNumber() : 0,
      ]);
    }
  }
}
