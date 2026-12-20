// Type-specific column rules for transactions (spec §4 table). Shared by forms, imports and the Data area.
import { z } from 'zod';
import { isValidDate } from '../../domain/dates';
import { TX_TYPES, type TxType } from '../../domain/types';
import type { Issue } from '../core';

const date = z.string().refine(isValidDate, { message: 'Invalid date' });
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Invalid time (HH:mm)' });
const currency = z.enum(['USD', 'ILS']);
const n = z.number().nullable();
const id = z.number().int().positive();

export const txRecordSchema = z.object({
  accountId: id,
  tradeDate: date,
  tradeTime: time.nullable(),
  type: z.enum(TX_TYPES),
  securityId: id.nullable(),
  quantity: n,
  price: n,
  currency: currency.nullable(),
  commission: z.number().min(0),
  otherFee: z.number().min(0),
  amount: n,
  fxFromCurrency: currency.nullable(),
  fxToCurrency: currency.nullable(),
  fxFromAmount: n,
  fxToAmount: n,
  fxRateIlsPerUsd: n,
  orderExpiryDate: date.nullable(),
  orderStatus: z.enum(['ACTIVE', 'EXECUTED', 'CANCELLED']).nullable(),
  tslRefPrice: n,
  tslStepType: z.enum(['PERCENT', 'AMOUNT']).nullable(),
  tslStepValue: n,
  isOpening: z.boolean(),
  isShort: z.boolean().optional(),
  orderIsManual: z.boolean(),
  originOrderId: id.nullable(),
  resetCashIls: n,
  resetCashUsd: n,
  notes: z.string().nullable(),
  sourceHash: z.string().nullable(),
  importBatchId: id.nullable(),
  sourceBuyId: id.nullable(),
});
export type TxRecordInput = z.infer<typeof txRecordSchema>;

type Field = keyof TxRecordInput;

const FX_FIELDS: Field[] = ['fxFromCurrency', 'fxToCurrency', 'fxFromAmount', 'fxToAmount', 'fxRateIlsPerUsd'];
const ORDER_FIELDS: Field[] = ['orderExpiryDate', 'orderStatus', 'tslRefPrice', 'tslStepType', 'tslStepValue'];
const TSL_FIELDS: Field[] = ['tslRefPrice', 'tslStepType', 'tslStepValue'];
const RESET_FIELDS: Field[] = ['resetCashIls', 'resetCashUsd'];

interface Rule {
  required: Field[];
  positive: Field[];
  /** Any sign but not zero. */
  nonZero?: Field[];
  empty: Field[];
}

const CASH_RULE: Rule = {
  required: ['currency', 'amount'],
  positive: ['amount'],
  empty: ['securityId', 'quantity', 'price', ...FX_FIELDS, ...ORDER_FIELDS, ...RESET_FIELDS],
};

/** A negative tax or fee is a refund: money back into the account. */
const CHARGE_RULE: Rule = { ...CASH_RULE, positive: [], nonZero: ['amount'] };

const RULES: Record<TxType, Rule> = {
  DEPOSIT: CASH_RULE,
  WITHDRAWAL: CASH_RULE,
  TAX: CHARGE_RULE,
  FEE: CHARGE_RULE,
  DIVIDEND: { ...CASH_RULE, empty: CASH_RULE.empty.filter((f) => f !== 'securityId') },
  // Price sign is checked by the service: positive, except custom securities (any sign).
  BUY: {
    required: ['securityId', 'quantity', 'price', 'currency'],
    positive: ['quantity'],
    empty: [...FX_FIELDS, ...ORDER_FIELDS, ...RESET_FIELDS],
  },
  SELL: {
    required: ['securityId', 'quantity', 'price', 'currency'],
    positive: ['quantity'],
    empty: [...FX_FIELDS, ...ORDER_FIELDS, ...RESET_FIELDS],
  },
  FX_CONVERSION: {
    required: ['fxFromCurrency', 'fxToCurrency', 'fxFromAmount', 'fxToAmount', 'fxRateIlsPerUsd'],
    positive: ['fxFromAmount', 'fxToAmount', 'fxRateIlsPerUsd'],
    empty: ['securityId', 'quantity', 'price', ...ORDER_FIELDS, ...RESET_FIELDS],
  },
  STOP_LOSS: {
    required: ['securityId', 'quantity', 'price', 'orderExpiryDate', 'orderStatus'],
    positive: ['quantity', 'price'],
    empty: [...FX_FIELDS, ...TSL_FIELDS, ...RESET_FIELDS],
  },
  TRAILING_STOP_LOSS: {
    required: ['securityId', 'quantity', 'price', 'orderExpiryDate', 'orderStatus', ...TSL_FIELDS],
    positive: ['quantity', 'price', 'tslRefPrice', 'tslStepValue'],
    empty: [...FX_FIELDS, ...RESET_FIELDS],
  },
  ACCOUNT_RESET: {
    required: ['tradeTime', ...RESET_FIELDS],
    positive: [],
    empty: ['securityId', 'quantity', 'price', 'amount', ...FX_FIELDS, ...ORDER_FIELDS],
  },
};

/** Validates a full transaction record. Returns the issues; empty when valid. */
export function validateTxRecord(input: unknown): { value?: TxRecordInput; issues: Issue[] } {
  const parsed = txRecordSchema.safeParse(input);
  if (!parsed.success) {
    return {
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), code: 'invalid', message: i.message })),
    };
  }
  const v = parsed.data;
  const issues: Issue[] = [];
  const rule = RULES[v.type];
  for (const f of rule.required) {
    if (v[f] === null) issues.push({ path: f, code: 'required', message: 'Required' });
  }
  for (const f of rule.positive) {
    const value = v[f];
    if (typeof value === 'number' && !(value > 0)) {
      issues.push({ path: f, code: 'positive', message: 'Must be greater than zero' });
    }
  }
  for (const f of rule.nonZero ?? []) {
    if (v[f] === 0) issues.push({ path: f, code: 'positive', message: 'Must not be zero' });
  }
  for (const f of rule.empty) {
    if (v[f] !== null) issues.push({ path: f, code: 'must_be_empty', message: `Not used for ${v.type}` });
  }
  // Fees belong to trades only; anywhere else they would be stored and silently ignored by cash.
  if (v.type !== 'BUY' && v.type !== 'SELL') {
    for (const f of ['commission', 'otherFee'] as const) {
      if (v[f] !== 0) issues.push({ path: f, code: 'must_be_empty', message: `Not used for ${v.type}` });
    }
  }
  if (v.type === 'ACCOUNT_RESET' && v.currency !== null) {
    issues.push({ path: 'currency', code: 'must_be_empty', message: 'Not used for ACCOUNT_RESET' });
  }
  if (v.isOpening && v.type !== 'BUY') {
    issues.push({ path: 'isOpening', code: 'must_be_empty', message: 'Only a BUY can be an opening position' });
  }
  if (v.isShort && v.type !== 'SELL') {
    issues.push({ path: 'isShort', code: 'must_be_empty', message: 'Only a SELL can be a short sale' });
  }
  if (v.type === 'FX_CONVERSION' && v.fxFromCurrency !== null && v.fxFromCurrency === v.fxToCurrency) {
    issues.push({ path: 'fxToCurrency', code: 'same_currency', message: 'From and to currencies must differ' });
  }
  if (v.originOrderId !== null && v.type !== 'SELL') {
    issues.push({ path: 'originOrderId', code: 'must_be_empty', message: 'Only a SELL can execute an order' });
  }
  return issues.length ? { issues } : { value: v, issues };
}
