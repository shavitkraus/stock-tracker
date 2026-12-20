// Commits a confirmed import preview in ONE database transaction (spec §12 intro) and records it
// in import_batches, so it can be undone (SPEC_ADDENDUM §D.5).
import { auditedInsert, auditedUpdate } from '../../db/repositories/audit';
import { insertRow, getRow, updateRow } from '../../db/sql';
import { securityRowFrom } from '../appData';
import { write, type ServiceEnv } from '../core';
import { createSecurityIn, setManualPriceIn, updateSecurityIn, type SecurityDraft } from '../securities';
import { saveTransactionIn, type SaveEffects, type TxDraft } from '../transactions';
import type { BrokerPlan, BrokerTx } from './brokerCsv';
import type { SecuritiesPlan, UpdateField } from './securitiesCsv';
import type { PlannedTx, TxPlan } from './transactionsCsv';

export type ImportKind = 'securities' | 'transactions' | 'broker';

export class ImportNotReadyError extends Error {
  constructor(message = 'The import still needs input') {
    super(message);
    this.name = 'ImportNotReadyError';
  }
}

async function startBatch(ctx: { tx: Parameters<typeof insertRow>[0]; now: string }, kind: ImportKind, fileName: string, total: number) {
  return insertRow(ctx.tx, 'import_batches', { kind, file_name: fileName || null, imported_at: ctx.now, rows_total: total });
}

// ----------------------------------------------------------------------------- securities

export interface SecuritiesCommitResult {
  batchId: number;
  created: number;
  updated: number;
  skipped: number;
}

/**
 * Creates the ticked new securities and updates the ticked existing ones — only in the ticked
 * fields. The file's price is applied as a MANUAL price (the next automatic quote replaces it for
 * securities with a quote symbol).
 */
export function commitSecuritiesPlan(
  env: ServiceEnv,
  plan: SecuritiesPlan,
  selection: {
    selected: ReadonlySet<number>;
    updateFields: ReadonlySet<UpdateField>;
    /**
     * Existing-security rows (index) whose price is taken from the file when 'price' is among
     * updateFields. Default: the rows with priceByDefault (not automatically priced).
     */
    priceRows?: ReadonlySet<number>;
  },
): Promise<SecuritiesCommitResult> {
  return write(env, 'IMPORT', async (ctx) => {
    if (plan.missingColumns.length) throw new ImportNotReadyError('Missing columns');
    const batchId = await startBatch(ctx, 'securities', plan.fileName, plan.counts.read);
    const created: { id: number; ticker: string; exchange: string; line: number }[] = [];
    const updated: { id: number; ticker: string; exchange: string; line: number; fields: UpdateField[] }[] = [];
    const fields = selection.updateFields;

    for (const row of plan.rows) {
      if (!selection.selected.has(row.index) || !row.draft) continue;
      const d = row.draft;
      if (row.status === 'new') {
        const priceOk = row.price !== null && (d.isCustom || row.price > 0);
        const id = await createSecurityIn(ctx, { ...d, notes: null }, { manualPrice: priceOk ? row.price : null });
        created.push({ id, ticker: d.ticker, exchange: d.exchange, line: row.line });
      } else if ((row.status === 'update' || row.status === 'unchanged') && row.existingId !== undefined) {
        const stored = await getRow(ctx.tx, 'securities', row.existingId);
        if (!stored) continue;
        const s = securityRowFrom(stored);
        const priceTicked = selection.priceRows ? selection.priceRows.has(row.index) : row.priceByDefault;
        const applied = row.changes.filter((f) => fields.has(f) && (f !== 'price' || priceTicked));
        if (applied.length === 0) continue;
        const pick = <T,>(f: UpdateField, fileValue: T, current: T) => (applied.includes(f) ? fileValue : current);
        const draft: SecurityDraft = {
          name: pick('name', d.name, s.name),
          ticker: s.ticker,
          exchange: s.exchange,
          isCustom: s.isCustom,
          quoteSymbol: pick('quoteSymbol', d.quoteSymbol, s.quoteSymbol),
          currency: s.currency,
          securityType: pick('securityType', d.securityType, s.securityType),
          industry: pick('industry', d.industry, s.industry),
          referenceNo: pick('referenceNo', d.referenceNo, s.referenceNo),
          notes: s.notes,
        };
        if (applied.some((f) => f !== 'price')) await updateSecurityIn(ctx, s.id, draft);
        if (applied.includes('price') && row.price !== null && (s.isCustom || row.price > 0)) {
          await setManualPriceIn(ctx, s.id, row.price);
        }
        updated.push({ id: s.id, ticker: s.ticker, exchange: s.exchange, line: row.line, fields: applied });
      }
    }

    const report = {
      kind: 'securities',
      fileName: plan.fileName,
      counts: plan.counts,
      masterAvailable: plan.masterAvailable,
      created,
      updated,
      corrections: plan.rows
        .filter((r) => r.corrections.length)
        .map((r) => ({ line: r.line, ticker: r.file.ticker, corrections: r.corrections })),
      excluded: plan.rows.filter((r) => r.status === 'excluded' || r.status === 'error').map((r) => ({ line: r.line, ticker: r.file.ticker, reason: r.reason })),
    };
    const imported = created.length + updated.length;
    await updateRow(ctx.tx, 'import_batches', batchId, {
      rows_imported: imported,
      rows_skipped: plan.counts.read - imported,
      report_json: JSON.stringify(report),
    });
    return { batchId, created: created.length, updated: updated.length, skipped: plan.counts.read - imported };
  });
}

// --------------------------------------------------------------------------- transactions

export interface TransactionsCommitResult {
  batchId: number;
  imported: number;
  openings: number;
  skipped: number;
  /** Already imported meanwhile (hash found at commit time). */
  alreadyImported: number;
  createdAccounts: string[];
  cancelledOrderIds: number[];
  /** Orders the orphan-order rule reduced and did not cancel later (first quantity before, last after). */
  reducedOrders: { orderId: number; from: number; to: number }[];
  /** Orders that existed before the import and were cancelled or reduced by it (restored by an undo). */
  changedExistingOrders: number;
}

/** State of an order that existed before the import, kept in report_json so an undo can restore it. */
export interface OrderBefore {
  orderId: number;
  before: { orderStatus: string; quantity: number | null };
}

function draftOf(p: PlannedTx, accountId: number, importBatchId: number): TxDraft {
  return {
    accountId,
    tradeDate: p.tradeDate,
    tradeTime: p.tradeTime,
    type: p.type,
    securityId: p.securityId,
    quantity: p.quantity,
    price: p.price,
    currency: p.type === 'ACCOUNT_RESET' ? null : p.currency,
    commission: p.type === 'BUY' || p.type === 'SELL' ? p.commission : 0,
    amount: p.type === 'BUY' || p.type === 'SELL' || p.type === 'STOP_LOSS' || p.type === 'ACCOUNT_RESET' ? null : p.amount,
    orderExpiryDate: p.orderExpiryDate,
    resetCashIls: p.resetCashIls,
    resetCashUsd: p.resetCashUsd,
    isOpening: p.isOpening,
    isShort: p.isShort ?? false,
    notes: p.notes,
    sourceHash: p.sourceHash,
    importBatchId,
  };
}

/**
 * Saves the ready rows of a confirmed plan, oldest first, through the same service as manual
 * entry (holdings check, orphan-order rule, derived caches). Opening positions are saved first.
 */
export function commitTransactionsPlan(env: ServiceEnv, plan: TxPlan): Promise<TransactionsCommitResult> {
  return write(env, 'IMPORT', async (ctx) => {
    if (!plan.ready) throw new ImportNotReadyError();
    const rows = plan.rows.filter((r) => r.status === 'ready' && r.tx).sort((a, b) => a.seq - b.seq);

    const accountIds = new Map<string, number>();
    const createdAccounts: string[] = [];
    for (const name of new Set([...rows.map((r) => r.accountName), ...plan.openings.map((o) => o.accountName)])) {
      const found = await ctx.tx.exec('SELECT id FROM accounts WHERE name = ?', [name]);
      if (found.length) accountIds.set(name, Number(found[0]!.id));
      else {
        accountIds.set(name, await auditedInsert(ctx, 'accounts', { name, color: '#3b82f6', is_active: true }));
        createdAccounts.push(name);
      }
    }

    const batchId = await startBatch(ctx, 'transactions', plan.fileName, plan.rows.length);
    const cancelled: number[] = [];
    const reduced = new Map<number, { orderId: number; from: number; to: number }>();
    const saved: { id: number; line: number | null }[] = [];
    // Pre-existing orders the orphan-order rule changed, with their state before the first change.
    const ordersBefore = new Map<number, OrderBefore>();
    const isBatchRow = async (id: number) => Number((await getRow(ctx.tx, 'transactions', id))?.import_batch_id) === batchId;
    const recordEffects = async (effects: SaveEffects) => {
      for (const r of effects.reducedOrders) {
        const prev = reduced.get(r.orderId);
        reduced.set(r.orderId, { orderId: r.orderId, from: prev?.from ?? r.from, to: r.to });
        if (!ordersBefore.has(r.orderId) && !(await isBatchRow(r.orderId))) {
          ordersBefore.set(r.orderId, { orderId: r.orderId, before: { orderStatus: 'ACTIVE', quantity: r.from } });
        }
      }
      for (const id of effects.cancelledOrderIds) {
        cancelled.push(id);
        if (ordersBefore.has(id) || (await isBatchRow(id))) continue;
        // Cancelling changes only the status (the rule touches ACTIVE orders only), so the stored
        // quantity is still the one before.
        const stored = await getRow(ctx.tx, 'transactions', id);
        const quantity = stored?.quantity === null || stored?.quantity === undefined ? null : Number(stored.quantity);
        ordersBefore.set(id, { orderId: id, before: { orderStatus: 'ACTIVE', quantity } });
      }
    };

    for (const o of plan.openings) {
      const effects = await saveTransactionIn(ctx, draftOf(o, accountIds.get(o.accountName)!, batchId), null, { origin: 'IMPORT' });
      saved.push({ id: effects.id, line: null });
      await recordEffects(effects);
    }
    let alreadyImported = 0;
    for (const row of rows) {
      const p = row.tx!;
      if (p.sourceHash && (await ctx.tx.exec('SELECT 1 FROM transactions WHERE source_hash = ? LIMIT 1', [p.sourceHash])).length) {
        alreadyImported++;
        continue;
      }
      const effects = await saveTransactionIn(ctx, draftOf(p, accountIds.get(row.accountName)!, batchId), null, { origin: 'IMPORT' });
      saved.push({ id: effects.id, line: row.line });
      await recordEffects(effects);
    }
    const reducedOrders = [...reduced.values()].filter((r) => !cancelled.includes(r.orderId));

    const imported = saved.length - plan.openings.length;
    const report = {
      kind: 'transactions',
      fileName: plan.fileName,
      createdAccountIds: createdAccounts.map((n) => accountIds.get(n)),
      createdAccounts,
      recon: {
        rowsRead: plan.recon.rowsRead,
        toImport: plan.recon.toImport,
        openings: plan.recon.openings,
        skipped: plan.recon.skipped,
        byStatus: plan.recon.byStatus,
      },
      cancelledOrderIds: cancelled,
      reducedOrders,
      // Orders that existed before the import and were changed by it; an undo restores them.
      ordersBefore: [...ordersBefore.values()],
      openings: plan.openings.map((o) => ({ accountName: o.accountName, securityId: o.securityId, date: o.tradeDate, quantity: o.quantity, price: o.price })),
      skippedRows: plan.rows
        .filter((r) => r.status !== 'ready')
        .map((r) => ({ line: r.line, status: r.status, reason: r.reason ?? null, ticker: r.file.ticker || null })),
    };
    await updateRow(ctx.tx, 'import_batches', batchId, {
      rows_imported: imported,
      rows_skipped: plan.rows.length - imported,
      report_json: JSON.stringify(report),
    });
    return {
      batchId,
      imported,
      openings: plan.openings.length,
      skipped: plan.rows.length - imported,
      alreadyImported,
      createdAccounts,
      cancelledOrderIds: cancelled,
      reducedOrders,
      changedExistingOrders: ordersBefore.size,
    };
  });
}

// -------------------------------------------------------------------- broker statement (§M)

export interface BrokerCommitResult {
  batchId: number;
  /** File rows saved (a conversion with a commission is one row and two transactions). */
  imported: number;
  /** Transferred shares and opening cash recorded before the file's rows. */
  openings: number;
  createdSecurities: number;
  errors: number;
  duplicates: number;
  cancelledOrders: number;
  reducedOrders: number;
}

/**
 * Saves the ready rows of a broker plan into its account, in the plan's order,
 * through the same service as manual entry. Rows that cannot be saved are left out (they are in
 * the error file), so importing the same file again later adds only what is still missing.
 */
export function commitBrokerPlan(env: ServiceEnv, plan: BrokerPlan): Promise<BrokerCommitResult> {
  return write(env, 'IMPORT', async (ctx) => {
    const batchId = await startBatch(ctx, 'broker', plan.fileName, plan.rows.length);
    const ordersBefore = new Map<number, OrderBefore>();
    const reduced = new Set<number>();
    const cancelled = new Set<number>();
    // Linked securities remember the broker's number, so the next file finds them without asking.
    const created: { id: number; ticker: string }[] = [];
    const ids = new Map<number, number>();
    for (const l of plan.links) {
      if (l.securityId < 0) {
        const used = [...plan.openings, ...plan.rows.flatMap((r) => (r.status === 'ready' ? r.txs : []))].some((x) => x.securityId === l.securityId);
        if (!used) continue;
        const id = await createSecurityIn(ctx, {
          name: l.name, ticker: l.symbol, exchange: 'TASE', currency: 'ILS', securityType: 'FUND', quoteSymbol: null, referenceNo: l.symbol,
        });
        ids.set(l.securityId, id);
        created.push({ id, ticker: l.symbol });
      } else {
        const row = await getRow(ctx.tx, 'securities', l.securityId);
        if (row && !row.reference_no) await auditedUpdate(ctx, 'securities', l.securityId, { reference_no: l.symbol });
      }
    }
    const save = async (draft: BrokerTx) => {
      const p = { ...draft, securityId: draft.securityId === null ? null : (ids.get(draft.securityId) ?? draft.securityId) };
      const effects = await saveTransactionIn(ctx, { ...p, accountId: plan.accountId, importBatchId: batchId }, null, { origin: 'IMPORT' });
      // This file holds no orders, so every changed order existed before it; an undo restores them.
      for (const r of effects.reducedOrders) {
        reduced.add(r.orderId);
        if (!ordersBefore.has(r.orderId)) ordersBefore.set(r.orderId, { orderId: r.orderId, before: { orderStatus: 'ACTIVE', quantity: r.from } });
      }
      for (const id of effects.cancelledOrderIds) {
        cancelled.add(id);
        if (ordersBefore.has(id)) continue;
        const stored = await getRow(ctx.tx, 'transactions', id);
        ordersBefore.set(id, { orderId: id, before: { orderStatus: 'ACTIVE', quantity: stored?.quantity == null ? null : Number(stored.quantity) } });
      }
    };

    for (const o of plan.openings) await save(o);
    let imported = 0;
    let duplicates = plan.counts.duplicate;
    // Sales last, so a sale never waits for a purchase that is still to be saved.
    const isSell = (x: BrokerPlan['rows'][number]) => Number(x.txs[0]?.type === 'SELL');
    for (const row of [...plan.rows].sort((a, b) => isSell(a) - isSell(b) || a.seq - b.seq)) {
      if (row.status !== 'ready') continue;
      if ((await ctx.tx.exec('SELECT 1 FROM transactions WHERE source_hash = ? AND account_id = ? LIMIT 1', [row.hash, plan.accountId])).length) {
        duplicates++;
        continue;
      }
      for (const x of row.txs) await save(x);
      imported++;
    }

    const reducedOrders = [...reduced].filter((id) => !cancelled.has(id)).length;
    await updateRow(ctx.tx, 'import_batches', batchId, {
      rows_imported: imported,
      rows_skipped: plan.rows.length - imported,
      report_json: JSON.stringify({
        kind: 'broker',
        fileName: plan.fileName,
        accountId: plan.accountId,
        brokerAccount: plan.brokerAccount,
        format: plan.format,
        created,
        openings: plan.openings.length,
        counts: plan.counts,
        ordersBefore: [...ordersBefore.values()],
        skippedRows: plan.rows.filter((r) => r.status !== 'ready').map((r) => ({ line: r.line, status: r.status, reason: r.reason ?? null, ticker: r.file.symbol || null })),
      }),
    });
    return { batchId, imported, openings: plan.openings.length, createdSecurities: created.length, errors: plan.counts.error, duplicates, cancelledOrders: cancelled.size, reducedOrders };
  });
}
