// Transaction use cases: save (add / edit), delete, execute an order, account update.
// Every path enforces spec §8.2 (no negative holding at any point) and §8.6 (no orphan orders).
import { grossOf } from '../domain/cash';
import { findIntegrityViolations, quantityHeld, type IntegrityViolation } from '../domain/holdings';
import { dec, moneyCurrencyOf, store6, storeMoney } from '../domain/money';
import { adjustOrdersToHolding, defaultOrderExpiry, linkedStopLoss, trailingTrigger } from '../domain/orders';
import { conversionFromAmounts, conversionFromRate, otherCurrency } from '../domain/fx';
import { ORDER_TYPES, type Currency, type Security, type TxType } from '../domain/types';
import type { SqlRunner } from '../db/client';
import { auditedDelete, auditedInsert, auditedUpdate, type AuditOrigin, type WriteContext } from '../db/repositories/audit';
import { loadActiveOrders, loadSecurity, loadTransaction, loadTransactions } from '../db/repositories/read';
import { txFromRow, txToValues, type TxRecord } from '../db/repositories/rows';
import { NotFoundError, ValidationError, write, type ServiceEnv } from './core';
import { rebuildDerived } from './derived';
import { setSetting } from './settings';
import { validateTxRecord } from './validation/transaction';

/** What a form, import or Data-area edit submits. Omitted fields are empty. */
export type TxDraft = Partial<Omit<TxRecord, 'id' | 'accountId' | 'tradeDate' | 'type'>> &
  Pick<TxRecord, 'accountId' | 'tradeDate' | 'type'>;

export interface SaveOptions {
  origin?: AuditOrigin;
  /** Data-area repair: save even when the holdings check fails (after an extra confirmation in the UI). */
  force?: boolean;
  /**
   * BUY only (spec §9.4 item 8): the Stop Loss order for the whole quantity bought.
   * - a value: a new BUY creates the order, linked by source_buy_id; an edited BUY updates its
   *   linked ACTIVE order (price, expiry, manual flag, quantity = the BUY's), or creates one when it
   *   has none (see linkedStopLoss for data saved before the link existed);
   * - null (the form's Stop Loss left empty): an edited BUY cancels its linked ACTIVE order;
   * - omitted (imports, Data area): orders are left alone.
   * Executed and cancelled orders are never changed.
   */
  withStopLoss?: { price: number; expiryDate?: string; isManual: boolean } | null;
}

export interface SaveEffects {
  /** The saved transaction (for an order converted to SELL: the new SELL). */
  id: number;
  createdOrderId: number | null;
  /** The Stop Loss order of an edited BUY that was updated with it. */
  updatedOrderId: number | null;
  executedOrderId: number | null;
  cancelledOrderIds: number[];
  reducedOrders: { orderId: number; from: number; to: number }[];
  /** Balances that are negative after the save: a warning, not an error (spec §8.1). */
  negativeCash: Partial<Record<Currency, number>>;
}

/** Refused because some running quantity would go negative (spec §8.2, §20.7). */
export class HoldingIntegrityError extends Error {
  readonly violations: IntegrityViolation[];
  constructor(violations: IntegrityViolation[]) {
    super(
      violations
        .map(
          (v) =>
            `Account ${v.accountId}, security ${v.securityId}: quantity would be ${v.quantityAfter.toString()} on ${v.date}`,
        )
        .join('; '),
    );
    this.name = 'HoldingIntegrityError';
    this.violations = violations;
  }
}

const NEW_ID = Number.MAX_SAFE_INTEGER; // sorts after every existing id, like a fresh insert
const isTrade = (t: TxType) => t === 'BUY' || t === 'SELL';
const isOrder = (t: TxType) => (ORDER_TYPES as readonly TxType[]).includes(t);
const usesSecurity = (t: TxType) => isTrade(t) || isOrder(t);

function emptyRecord(draft: TxDraft): Omit<TxRecord, 'id'> {
  return {
    tradeTime: null,
    securityId: null,
    quantity: null,
    price: null,
    currency: null,
    commission: 0,
    otherFee: 0,
    amount: null,
    fxFromCurrency: null,
    fxToCurrency: null,
    fxFromAmount: null,
    fxToAmount: null,
    fxRateIlsPerUsd: null,
    orderExpiryDate: null,
    orderStatus: null,
    tslRefPrice: null,
    tslStepType: null,
    tslStepValue: null,
    isOpening: false,
    isShort: false,
    orderIsManual: false,
    originOrderId: null,
    resetCashIls: null,
    resetCashUsd: null,
    notes: null,
    sourceHash: null,
    importBatchId: null,
    sourceBuyId: null,
    ...draft,
  };
}

const r6 = (x: number | null) => (x === null ? null : store6(x));
const r2 = (x: number | null) => (x === null ? null : storeMoney(x));

/**
 * Fields a form never shows. On an edit they keep their stored value unless the draft names them
 * (even as null): an import hash (§8.8), the executed-order link, the opening flag, an order's
 * status, a Stop Loss order's link to the BUY that created it.
 */
const BOOKKEEPING = ['sourceHash', 'importBatchId', 'originOrderId', 'isOpening', 'isShort', 'orderStatus', 'sourceBuyId'] as const;

function keepBookkeeping(existing: TxRecord, draft: TxDraft): TxDraft {
  if (existing.type !== draft.type) return draft;
  const kept: Partial<TxRecord> = {};
  for (const key of BOOKKEEPING) if (!(key in draft)) Object.assign(kept, { [key]: existing[key] });
  return { ...kept, ...draft };
}

/** Fills derived fields and applies storage rounding (spec §4, §5, §8.5, §8.6). */
function normalise(draft: TxDraft, security: Security | undefined): Omit<TxRecord, 'id'> {
  const t = emptyRecord(draft);
  t.quantity = r6(t.quantity);
  t.price = r6(t.price);
  t.commission = storeMoney(t.commission);
  t.otherFee = storeMoney(t.otherFee);
  t.amount = r2(t.amount);
  t.resetCashIls = r2(t.resetCashIls);
  t.resetCashUsd = r2(t.resetCashUsd);
  t.notes = t.notes?.trim() || null;

  if (usesSecurity(t.type) && security) {
    t.currency = moneyCurrencyOf(security.currency);
    if (isTrade(t.type)) {
      if (security.isCustom && t.price === null) t.price = 0;
      t.amount = storeMoney(grossOf({ ...t, id: 0 }, new Map([[security.id, security]])));
    }
  }
  if (isOrder(t.type)) {
    t.orderStatus ??= 'ACTIVE';
    if (t.type === 'TRAILING_STOP_LOSS' && t.tslRefPrice !== null && t.tslStepType && t.tslStepValue !== null) {
      t.tslRefPrice = store6(t.tslRefPrice);
      t.tslStepValue = store6(t.tslStepValue);
      t.price = trailingTrigger(t.tslRefPrice, t.tslStepType, t.tslStepValue).toNumber();
    }
  }
  if (t.type === 'FX_CONVERSION' && t.fxFromCurrency && t.fxFromAmount !== null && t.fxFromAmount > 0) {
    t.fxFromAmount = storeMoney(t.fxFromAmount);
    t.fxToCurrency = otherCurrency(t.fxFromCurrency);
    const hasRate = t.fxRateIlsPerUsd !== null && t.fxRateIlsPerUsd > 0;
    const hasTo = t.fxToAmount !== null && t.fxToAmount > 0;
    const fromRate = hasRate ? conversionFromRate(t.fxFromCurrency, t.fxFromAmount, t.fxRateIlsPerUsd!) : null;
    // A to-amount that the rate itself produces keeps the typed rate. A different to-amount is the
    // amount actually received: it wins and the rate is recomputed from the two amounts (spec §8.5).
    if (hasTo && !(fromRate && fromRate.toAmount.eq(storeMoney(t.fxToAmount!)))) {
      const c = conversionFromAmounts(t.fxFromCurrency, t.fxFromAmount, t.fxToAmount!);
      t.fxToAmount = c.toAmount.toNumber();
      t.fxRateIlsPerUsd = c.rate.toNumber();
    } else if (fromRate) {
      t.fxToAmount = fromRate.toAmount.toNumber();
      t.fxRateIlsPerUsd = fromRate.rate.toNumber();
    }
  }
  return t;
}

async function validate(tx: SqlRunner, t: Omit<TxRecord, 'id'>, security: Security | undefined): Promise<void> {
  const { issues } = validateTxRecord(t);
  if ((await tx.exec('SELECT 1 FROM accounts WHERE id = ?', [t.accountId])).length === 0) {
    issues.push({ path: 'accountId', code: 'not_found', message: 'Account not found' });
  }
  if (t.securityId !== null && !security) {
    issues.push({ path: 'securityId', code: 'not_found', message: 'Security not found' });
  }
  if (isTrade(t.type) && security && !security.isCustom && t.price !== null && !(t.price > 0)) {
    issues.push({ path: 'price', code: 'positive', message: 'Must be greater than zero' });
  }
  if (issues.length) throw new ValidationError(issues);
}

interface Pair {
  accountId: number;
  securityId: number;
}
const pairKey = (p: Pair) => `${p.accountId}:${p.securityId}`;
const tradePair = (t: Pick<TxRecord, 'type' | 'accountId' | 'securityId'>): Pair | null =>
  isTrade(t.type) && t.securityId !== null ? { accountId: t.accountId, securityId: t.securityId } : null;

/** Checks the running quantity of the affected pairs after replacing / adding / removing one row. */
async function checkHoldings(
  tx: SqlRunner,
  pairs: Pair[],
  change: { removeId?: number; add?: TxRecord },
  force: boolean,
): Promise<void> {
  if (pairs.length === 0 || force) return;
  const accounts = [...new Set(pairs.map((p) => p.accountId))];
  let txs = await loadTransactions(tx, accounts);
  if (change.removeId !== undefined) txs = txs.filter((t) => t.id !== change.removeId);
  if (change.add) txs.push(change.add);
  const keys = new Set(pairs.map(pairKey));
  const violations = findIntegrityViolations(txs).filter((v) => keys.has(pairKey(v)));
  if (violations.length) throw new HoldingIntegrityError(violations);
}

/** Order quantity may not exceed what is held, with the row being edited left out (spec §8.6). */
async function checkOrderQuantity(tx: SqlRunner, t: Omit<TxRecord, 'id'>, editedId?: number): Promise<void> {
  if (!isOrder(t.type) || t.orderStatus !== 'ACTIVE' || t.securityId === null) return;
  const held = quantityHeld(await loadTransactions(tx, [t.accountId]), t.accountId, t.securityId, editedId);
  if (dec(t.quantity).gt(held)) {
    throw new ValidationError([
      {
        path: 'quantity',
        code: 'exceeds_holding',
        message: `Only ${held.toString()} held`,
        params: { available: Math.max(0, held.toNumber()) },
      },
    ]);
  }
}

/**
 * Applies "no orphan orders": active orders above what is left are reduced, and cancelled when
 * the position closes. Tasks are not touched: they are not tied to the holding (owner decision).
 */
async function settleAfterTrades(
  ctx: WriteContext,
  pairs: Pair[],
  effects: SaveEffects,
): Promise<void> {
  for (const p of pairs) {
    const remaining = quantityHeld(await loadTransactions(ctx.tx, [p.accountId]), p.accountId, p.securityId);
    const orders = await loadActiveOrders(ctx.tx, p.accountId, p.securityId);
    for (const adj of adjustOrdersToHolding(orders, remaining)) {
      if (adj.action === 'CANCEL') {
        await auditedUpdate(ctx, 'transactions', adj.orderId, { order_status: 'CANCELLED' });
        effects.cancelledOrderIds.push(adj.orderId);
      } else {
        const to = store6(adj.toQuantity);
        await auditedUpdate(ctx, 'transactions', adj.orderId, { quantity: to });
        effects.reducedOrders.push({ orderId: adj.orderId, from: adj.fromQuantity, to });
      }
    }
  }
}

async function negativeCash(tx: SqlRunner, accountId: number): Promise<Partial<Record<Currency, number>>> {
  const rows = await tx.exec('SELECT currency, balance FROM cash_cache WHERE account_id = ? AND balance < 0', [accountId]);
  return Object.fromEntries(rows.map((r) => [String(r.currency), Number(r.balance)]));
}

function newEffects(): SaveEffects {
  return {
    id: 0,
    createdOrderId: null,
    updatedOrderId: null,
    executedOrderId: null,
    cancelledOrderIds: [],
    reducedOrders: [],
    negativeCash: {},
  };
}

/** The ACTIVE Stop Loss order belonging to a stored BUY (see linkedStopLoss), or null. */
export async function findLinkedStopLoss(tx: SqlRunner, buy: Pick<TxRecord, 'id' | 'accountId' | 'securityId'>): Promise<TxRecord | null> {
  const rows = await tx.exec(
    `SELECT * FROM transactions
     WHERE type = 'STOP_LOSS' AND (source_buy_id = ? OR (account_id = ? AND security_id IS ?))
     ORDER BY id`,
    [buy.id, buy.accountId, buy.securityId],
  );
  return linkedStopLoss(rows.map(txFromRow), buy);
}

/** Adds or edits a transaction inside an open write context. */
export async function saveTransactionIn(
  ctx: WriteContext,
  draft: TxDraft,
  existingId: number | null,
  opts: SaveOptions = {},
): Promise<SaveEffects> {
  const effects = newEffects();
  const existing = existingId === null ? undefined : await loadTransaction(ctx.tx, existingId);
  if (existingId !== null && !existing) throw new NotFoundError('Transaction', existingId);

  // Changing an order's type to SELL executes it (spec §8.6).
  if (existing && isOrder(existing.type) && draft.type === 'SELL') {
    if (existing.orderStatus !== 'ACTIVE') {
      throw new ValidationError([{ path: 'type', code: 'order_not_active', message: 'Only an active order can be executed' }]);
    }
    await auditedUpdate(ctx, 'transactions', existing.id, { order_status: 'EXECUTED' });
    const result = await saveTransactionIn(ctx, { ...draft, originOrderId: existing.id }, null, opts);
    return { ...result, executedOrderId: existing.id };
  }

  const security = draft.securityId != null ? await loadSecurity(ctx.tx, draft.securityId) : undefined;
  const record = normalise(existing ? keepBookkeeping(existing, draft) : draft, security);
  await validate(ctx.tx, record, security);

  const pairs = new Map<string, Pair>();
  for (const p of [tradePair(record), existing ? tradePair(existing) : null]) if (p) pairs.set(pairKey(p), p);
  await checkHoldings(
    ctx.tx,
    [...pairs.values()],
    { removeId: existing?.id, add: { ...record, id: existing?.id ?? NEW_ID } },
    Boolean(opts.force),
  );
  await checkOrderQuantity(ctx.tx, record, existing?.id);

  const values = txToValues(record);
  if (existing) {
    await auditedUpdate(ctx, 'transactions', existing.id, values);
    effects.id = existing.id;
  } else {
    effects.id = await auditedInsert(ctx, 'transactions', values);
  }

  if (record.type === 'BUY' && opts.withStopLoss !== undefined) {
    const sl = opts.withStopLoss;
    // Only an edited BUY can have an order already (its account and security as stored).
    const linked = existing?.type === 'BUY' ? await findLinkedStopLoss(ctx.tx, existing) : null;
    if (sl === null) {
      if (linked) {
        await auditedUpdate(ctx, 'transactions', linked.id, { order_status: 'CANCELLED' });
        effects.cancelledOrderIds.push(linked.id);
      }
    } else if (linked) {
      // The order follows the BUY: whole quantity, same account and security.
      await auditedUpdate(ctx, 'transactions', linked.id, {
        account_id: record.accountId,
        security_id: record.securityId,
        currency: record.currency,
        quantity: record.quantity,
        price: store6(sl.price),
        order_expiry_date: sl.expiryDate ?? linked.orderExpiryDate ?? defaultOrderExpiry(record.tradeDate),
        order_is_manual: sl.isManual ? 1 : 0,
        source_buy_id: effects.id,
      });
      effects.updatedOrderId = linked.id;
    } else {
      effects.createdOrderId = await auditedInsert(
        ctx,
        'transactions',
        txToValues({
          ...emptyRecord({ accountId: record.accountId, tradeDate: record.tradeDate, type: 'STOP_LOSS' }),
          tradeTime: record.tradeTime,
          securityId: record.securityId,
          quantity: record.quantity,
          price: store6(sl.price),
          currency: record.currency,
          orderExpiryDate: sl.expiryDate ?? defaultOrderExpiry(record.tradeDate),
          orderStatus: 'ACTIVE',
          orderIsManual: sl.isManual,
          sourceBuyId: effects.id,
        }),
      );
    }
  }

  await settleAfterTrades(ctx, [...pairs.values()], effects);
  if (ctx.origin === 'APP' && isTrade(record.type)) await setSetting(ctx.tx, 'tx.lastCommission', record.commission, ctx.now);

  const accounts = new Set([record.accountId, ...(existing ? [existing.accountId] : [])]);
  await rebuildDerived(ctx.tx, [...accounts]);
  effects.negativeCash = await negativeCash(ctx.tx, record.accountId);
  return effects;
}

export function saveTransaction(
  env: ServiceEnv,
  draft: TxDraft,
  existingId: number | null = null,
  opts: SaveOptions = {},
): Promise<SaveEffects> {
  return write(env, opts.origin ?? 'APP', (ctx) => saveTransactionIn(ctx, draft, existingId, opts));
}

export async function deleteTransactionIn(ctx: WriteContext, id: number, force = false): Promise<SaveEffects> {
  const effects = newEffects();
  const existing = await loadTransaction(ctx.tx, id);
  if (!existing) throw new NotFoundError('Transaction', id);
  const pair = tradePair(existing);
  await checkHoldings(ctx.tx, pair ? [pair] : [], { removeId: id }, force);
  await auditedDelete(ctx, 'transactions', id);
  if (pair) await settleAfterTrades(ctx, [pair], effects);
  await rebuildDerived(ctx.tx, [existing.accountId]);
  effects.id = id;
  effects.negativeCash = await negativeCash(ctx.tx, existing.accountId);
  return effects;
}

export function deleteTransaction(env: ServiceEnv, id: number, opts: { origin?: AuditOrigin; force?: boolean } = {}) {
  return write(env, opts.origin ?? 'APP', (ctx) => deleteTransactionIn(ctx, id, Boolean(opts.force)));
}

/**
 * Executes an ACTIVE order (spec §8.6): a SELL at the stop price for the order's quantity,
 * dated `saleDate`, linked by origin_order_id; the order becomes EXECUTED.
 */
export function executeOrder(
  env: ServiceEnv,
  orderId: number,
  sale: { date: string; time?: string | null; commission?: number; otherFee?: number },
): Promise<SaveEffects> {
  return write(env, 'APP', async (ctx) => {
    const order = await loadTransaction(ctx.tx, orderId);
    if (!order || !isOrder(order.type)) throw new NotFoundError('Order', orderId);
    return saveTransactionIn(
      ctx,
      {
        accountId: order.accountId,
        tradeDate: sale.date,
        tradeTime: sale.time ?? null,
        type: 'SELL',
        securityId: order.securityId,
        quantity: order.quantity,
        price: order.price,
        commission: sale.commission ?? 0,
        otherFee: sale.otherFee ?? 0,
      },
      orderId,
    );
  });
}

/** Account Update (ACCOUNT_RESET): cash is computed from this record onwards (spec §9.9). */
export function accountUpdate(
  env: ServiceEnv,
  accountId: number,
  values: { date: string; time: string; cashIls: number; cashUsd: number; notes?: string },
): Promise<SaveEffects> {
  return saveTransaction(env, {
    accountId,
    tradeDate: values.date,
    tradeTime: values.time,
    type: 'ACCOUNT_RESET',
    resetCashIls: values.cashIls,
    resetCashUsd: values.cashUsd,
    notes: values.notes ?? null,
  });
}
