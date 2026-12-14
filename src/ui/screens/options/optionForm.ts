// Pure logic of the option form (SPEC_ADDENDUM §D.1–D.2): the form state, the draft sent to the
// service, validation issues (the service's zod schema, with stable codes) and the live previews
// of the generated name, the total and the realised P/L.
import { dec, roundMoney, type Decimal } from '../../../domain/money';
import { optionDisplayName, optionRealisedPl, optionTotal } from '../../../domain/options';
import type { OptionPosition } from '../../../domain/types';
import type { Issue } from '../../../services/core';
import { optionIssues, type OptionDraft } from '../../../services/options';
import { parseNumberInput } from '../../format';

export interface OptionFormState {
  accountId: number | null;
  optionType: 'CALL' | 'PUT';
  side: 'BUY' | 'SELL';
  underlyingSecurityId: number | null;
  expiryDate: string;
  strike: string;
  delta: string;
  iv: string;
  /** Contracts as typed; the sign is taken from the side. */
  quantity: string;
  openDate: string;
  openTime: string;
  openPrice: string;
  openCommission: string;
  strategyId: number | null;
  notes: string;
  /** The option is closed (or expired): the closing fields are shown and saved. */
  closed: boolean;
  closeDate: string;
  closeTime: string;
  closePrice: string;
  closeCommission: string;
  /** Manual last price (USD per unit), open options only (SPEC_ADDENDUM §D.7); empty = none. */
  lastPrice: string;
}

const text = (n: number | null | undefined): string => (n === null || n === undefined ? '' : String(n));

export function initialOptionForm(
  option: OptionPosition | null,
  defaults: { accountId: number | null; today: string; /** Time now (HH:MM): the opening time of a new option. */ now?: string; commission: number | null; strategyId?: number | null; underlyingSecurityId?: number | null },
): OptionFormState {
  if (option) {
    return {
      accountId: option.accountId,
      optionType: option.optionType,
      side: option.side,
      underlyingSecurityId: option.underlyingSecurityId,
      expiryDate: option.expiryDate,
      strike: text(option.strike),
      delta: text(option.delta),
      iv: text(option.iv),
      quantity: text(Math.abs(option.quantity)),
      openDate: option.openDate,
      openTime: option.openTime ?? '',
      openPrice: text(option.openPrice),
      openCommission: text(option.openCommission),
      strategyId: option.strategyId,
      notes: option.notes ?? '',
      closed: option.closePrice !== null,
      closeDate: option.closeDate ?? '',
      closeTime: option.closeTime ?? '',
      closePrice: text(option.closePrice),
      closeCommission: text(option.closeCommission),
      lastPrice: text(option.lastPrice),
    };
  }
  return {
    accountId: defaults.accountId,
    optionType: 'CALL',
    side: 'BUY',
    underlyingSecurityId: defaults.underlyingSecurityId ?? null,
    expiryDate: '',
    strike: '',
    delta: '',
    iv: '',
    quantity: '1',
    openDate: defaults.today,
    openTime: defaults.now ?? '',
    openPrice: '',
    openCommission: text(defaults.commission),
    strategyId: defaults.strategyId ?? null,
    notes: '',
    closed: false,
    closeDate: '',
    closeTime: '',
    closePrice: '',
    closeCommission: '',
    lastPrice: '',
  };
}

/** Required numbers, the optional ones (empty = 0) and the closing ones. */
const REQUIRED_NUMBERS = ['strike', 'delta', 'iv', 'quantity', 'openPrice'] as const;

/**
 * The draft for createOption / updateOption, or the issues that stop it. Text that is not a number
 * gives 'number'; everything else is checked by the service's schema (codes such as required,
 * positive, not_zero, invalid_date), so the form and the service agree.
 */
export function buildOptionDraft(f: OptionFormState): { draft: OptionDraft | null; issues: Issue[] } {
  const local: Issue[] = [];
  const num = (path: string, value: string, emptyAs: number | undefined): number | undefined => {
    const n = parseNumberInput(value);
    if (n === undefined) {
      local.push({ path, code: 'number', message: 'Enter a number' });
      return undefined;
    }
    return n === null ? emptyAs : n;
  };

  const numbers: Record<string, number | undefined> = {};
  for (const key of REQUIRED_NUMBERS) numbers[key] = num(key, f[key], undefined);
  const quantity = numbers.quantity === undefined ? undefined : Math.abs(numbers.quantity);
  const openCommission = num('openCommission', f.openCommission, 0);
  const closePrice = f.closed ? num('closePrice', f.closePrice, undefined) : null;
  const closeCommission = f.closed ? num('closeCommission', f.closeCommission, 0) : 0;
  // Open options only: empty clears the price (or keeps none); a closed option's prices are left as stored.
  const lastPrice = f.closed ? undefined : num('lastPrice', f.lastPrice, undefined);

  const candidate = {
    accountId: f.accountId ?? undefined,
    underlyingSecurityId: f.underlyingSecurityId ?? undefined,
    optionType: f.optionType,
    side: f.side,
    expiryDate: f.expiryDate || undefined,
    strike: numbers.strike,
    delta: numbers.delta,
    iv: numbers.iv,
    quantity,
    openDate: f.openDate || undefined,
    openTime: f.openTime || null,
    openPrice: numbers.openPrice,
    openCommission,
    strategyId: f.strategyId,
    notes: f.notes.trim() || null,
    closeDate: f.closed ? f.closeDate || undefined : null,
    closeTime: f.closed ? f.closeTime || null : null,
    closePrice: f.closed ? closePrice : null,
    closeCommission: f.closed ? closeCommission : 0,
    ...(f.closed ? {} : { lastPrice: parseNumberInput(f.lastPrice) === null ? null : lastPrice }),
  };
  // A field with a local issue keeps that one; the schema reports the rest.
  const seen = new Set(local.map((i) => i.path));
  const issues = [...local, ...optionIssues(candidate).filter((i) => !seen.has(i.path))];
  return issues.length ? { draft: null, issues } : { draft: candidate as OptionDraft, issues: [] };
}

export interface OptionPreview {
  /** Null until the underlying, expiry and strike are known. */
  name: string | null;
  /** Signed contracts (negative when selling), or null. */
  signedQuantity: number | null;
  /** quantity × price × 100, negative for a sale; null until both are known. */
  total: Decimal | null;
  /** Realised P/L when the closing fields are filled. */
  realisedPl: Decimal | null;
}

export function optionPreview(f: OptionFormState, ticker: string | null): OptionPreview {
  const n = (s: string) => {
    const v = parseNumberInput(s);
    return typeof v === 'number' ? v : null;
  };
  const strike = n(f.strike);
  const contracts = n(f.quantity);
  const signedQuantity = contracts === null || contracts === 0 ? null : f.side === 'SELL' ? -Math.abs(contracts) : Math.abs(contracts);
  const price = n(f.openPrice);
  const name = ticker && f.expiryDate && strike !== null && strike > 0 ? optionDisplayName(ticker, f.expiryDate, strike, f.optionType) : null;
  const total = signedQuantity !== null && price !== null ? optionTotal(signedQuantity, price) : null;
  let realisedPl: Decimal | null = null;
  const closePrice = f.closed ? n(f.closePrice) : null;
  if (signedQuantity !== null && price !== null && closePrice !== null) {
    realisedPl = closePreviewPl(
      { quantity: signedQuantity, openPrice: price, openCommission: n(f.openCommission) ?? 0 },
      closePrice,
      n(f.closeCommission) ?? 0,
    );
  }
  return { name, signedQuantity, total, realisedPl };
}

/**
 * Allowed close dates of the Close dialog: from the open date to the expiry date (an option can be
 * closed on its expiry day), and not in the future. The default is today, or the last allowed day.
 */
export function closeDateBounds(o: Pick<OptionPosition, 'openDate' | 'expiryDate'>, today: string): { min: string; max: string; initial: string } {
  const max = o.expiryDate < today ? o.expiryDate : today;
  return { min: o.openDate, max, initial: max };
}

export function closeDateIssue(
  date: string,
  o: Pick<OptionPosition, 'openDate' | 'expiryDate'>,
  today: string,
): 'required' | 'before_open' | 'after_expiry' | 'in_future' | null {
  if (!date) return 'required';
  if (date < o.openDate) return 'before_open';
  if (date > o.expiryDate) return 'after_expiry';
  if (date > today) return 'in_future';
  return null;
}

/** Realised P/L if the option were closed at `closePrice` with `closeCommission` (the Close dialog's preview). */
export function closePreviewPl(
  o: Pick<OptionPosition, 'quantity' | 'openPrice' | 'openCommission'>,
  closePrice: number,
  closeCommission: number,
): Decimal {
  const pl = optionRealisedPl({
    id: 0,
    accountId: 0,
    underlyingSecurityId: 0,
    optionType: 'CALL',
    side: o.quantity < 0 ? 'SELL' : 'BUY',
    expiryDate: '',
    strike: 1,
    delta: 0,
    iv: 0,
    quantity: o.quantity,
    openDate: '',
    openTime: null,
    openPrice: o.openPrice,
    openCommission: o.openCommission,
    closeDate: '',
    closeTime: null,
    closePrice,
    closeCommission,
    closeReason: 'CLOSED',
    strategyId: null,
    notes: null,
  });
  return roundMoney(pl ?? dec(0));
}
