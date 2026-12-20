// Import batches: list and undo (SPEC_ADDENDUM §D.5).
import { sortChrono } from '../../domain/chrono';
import type { SqlRunner } from '../../db/client';
import { adjustOrdersToHolding } from '../../domain/orders';
import { quantityHeld } from '../../domain/holdings';
import { store6 } from '../../domain/money';
import { auditedDelete, auditedUpdate } from '../../db/repositories/audit';
import { loadActiveOrders, loadTransactions } from '../../db/repositories/read';
import { txFromRow } from '../../db/repositories/rows';
import { getRow, updateRow } from '../../db/sql';
import { NotFoundError, write, type ServiceEnv } from '../core';
import { rebuildDerived } from '../derived';
import { securityReferencesIn } from '../securities';
import { deleteTransactionIn } from '../transactions';
import type { OrderBefore } from './commit';

export interface ImportBatch {
  id: number;
  kind: string;
  fileName: string | null;
  importedAt: string;
  rowsTotal: number | null;
  rowsImported: number | null;
  rowsSkipped: number | null;
  /** Transactions still linked to the batch. */
  transactions: number;
  undoneAt: string | null;
  report: Record<string, unknown> | null;
}

function parseReport(v: unknown): Record<string, unknown> | null {
  if (typeof v !== 'string' || !v) return null;
  try {
    return JSON.parse(v) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Every import batch, newest first. */
export async function listImportBatches(r: SqlRunner): Promise<ImportBatch[]> {
  const rows = await r.exec(
    `SELECT b.*, (SELECT COUNT(*) FROM transactions t WHERE t.import_batch_id = b.id) AS tx_count
     FROM import_batches b ORDER BY b.imported_at DESC, b.id DESC`,
  );
  return rows.map((b) => {
    const report = parseReport(b.report_json);
    const undo = report?.undo as { at?: string } | undefined;
    return {
      id: Number(b.id),
      kind: String(b.kind),
      fileName: b.file_name === null ? null : String(b.file_name),
      importedAt: String(b.imported_at),
      rowsTotal: b.rows_total === null ? null : Number(b.rows_total),
      rowsImported: b.rows_imported === null ? null : Number(b.rows_imported),
      rowsSkipped: b.rows_skipped === null ? null : Number(b.rows_skipped),
      transactions: Number(b.tx_count ?? 0),
      undoneAt: undo?.at ?? null,
      report,
    };
  });
}

export class BatchAlreadyUndoneError extends Error {
  constructor() {
    super('This import was already undone');
    this.name = 'BatchAlreadyUndoneError';
  }
}

export interface UndoResult {
  deletedTransactions: number;
  deletedSecurities: number;
  /** Securities created by the batch that are now used elsewhere, so they were kept. */
  keptSecurities: number;
  deletedAccounts: number;
  /** Orders that existed before the import and were cancelled or reduced by it, now restored. */
  restoredOrders: number;
}

/**
 * Undoes an import in one write: deletes the batch's transactions newest first (so the holdings
 * check never sees a negative quantity on the way), then — for a securities batch — the securities
 * it created that nothing references, and accounts the batch created that are now empty. Updates
 * made to existing securities are not reverted. Orders that existed before the import and that it
 * cancelled or reduced are restored (report_json.ordersBefore). The undo is recorded in report_json.
 */
export function undoImportBatch(env: ServiceEnv, batchId: number): Promise<UndoResult> {
  return write(env, 'IMPORT', async (ctx) => {
    const batch = await getRow(ctx.tx, 'import_batches', batchId);
    if (!batch) throw new NotFoundError('Import batch', batchId);
    const report = parseReport(batch.report_json) ?? {};
    if (report.undo) throw new BatchAlreadyUndoneError();

    const txs = (await ctx.tx.exec('SELECT * FROM transactions WHERE import_batch_id = ?', [batchId])).map(txFromRow);
    const newestFirst = sortChrono(txs).reverse();
    for (const t of newestFirst) {
      if (await getRow(ctx.tx, 'transactions', t.id)) await deleteTransactionIn(ctx, t.id);
    }

    // Orders that existed before the import and were cancelled or reduced by it: restore their
    // status and quantity, then apply the orphan-order rule again in case holdings changed since.
    let restoredOrders = 0;
    const restoredPairs = new Map<string, { accountId: number; securityId: number }>();
    for (const o of (report.ordersBefore as OrderBefore[] | undefined) ?? []) {
      const stored = await getRow(ctx.tx, 'transactions', o.orderId);
      if (!stored || Number(stored.import_batch_id) === batchId) continue;
      // An order the owner executed or that expired since is left as it is.
      if (stored.order_status !== 'ACTIVE' && stored.order_status !== 'CANCELLED') continue;
      await auditedUpdate(ctx, 'transactions', o.orderId, { order_status: o.before.orderStatus, quantity: o.before.quantity });
      restoredOrders++;
      const accountId = Number(stored.account_id);
      const securityId = Number(stored.security_id);
      restoredPairs.set(`${accountId}|${securityId}`, { accountId, securityId });
    }
    for (const p of restoredPairs.values()) {
      const remaining = quantityHeld(await loadTransactions(ctx.tx, [p.accountId]), p.accountId, p.securityId);
      for (const adj of adjustOrdersToHolding(await loadActiveOrders(ctx.tx, p.accountId, p.securityId), remaining)) {
        if (adj.action === 'CANCEL') await auditedUpdate(ctx, 'transactions', adj.orderId, { order_status: 'CANCELLED' });
        else await auditedUpdate(ctx, 'transactions', adj.orderId, { quantity: store6(adj.toQuantity) });
      }
    }
    if (restoredPairs.size) await rebuildDerived(ctx.tx, [...new Set([...restoredPairs.values()].map((p) => p.accountId))]);

    let deletedSecurities = 0;
    let keptSecurities = 0;
    const created = (report.created as { id: number }[] | undefined) ?? [];
    if (batch.kind === 'securities' || batch.kind === 'broker') {
      for (const { id } of created) {
        if (!(await getRow(ctx.tx, 'securities', id))) continue;
        const refs = await securityReferencesIn(ctx.tx, id);
        if (Object.values(refs).some((n) => n > 0)) {
          keptSecurities++;
          continue;
        }
        await auditedDelete(ctx, 'securities', id);
        deletedSecurities++;
      }
    }

    let deletedAccounts = 0;
    for (const id of (report.createdAccountIds as number[] | undefined) ?? []) {
      if (!(await getRow(ctx.tx, 'accounts', id))) continue;
      const used = await ctx.tx.exec(
        `SELECT 1 FROM transactions WHERE account_id = ? UNION ALL SELECT 1 FROM tasks WHERE account_id = ?
         UNION ALL SELECT 1 FROM options WHERE account_id = ? LIMIT 1`,
        [id, id, id],
      );
      if (used.length) continue;
      await ctx.tx.exec('DELETE FROM holdings_cache WHERE account_id = ?', [id]);
      await ctx.tx.exec('DELETE FROM cash_cache WHERE account_id = ?', [id]);
      await auditedDelete(ctx, 'accounts', id);
      deletedAccounts++;
    }

    const result: UndoResult = { deletedTransactions: newestFirst.length, deletedSecurities, keptSecurities, deletedAccounts, restoredOrders };
    await updateRow(ctx.tx, 'import_batches', batchId, {
      report_json: JSON.stringify({ ...report, undo: { at: ctx.now, ...result } }),
    });
    return result;
  });
}
