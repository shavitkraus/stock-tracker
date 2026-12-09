// "Default fees" section of the account form (owner request, 2026-12-07): four fee sets
// (stocks / options × ₪ / $), each with an amount per unit (share or contract) and a minimum —
// no fixed per-trade amount. A compact grid from tablet width up; one card per set on phones.
import { useTranslation } from 'react-i18next';
import { FEE_KEYS, type AccountFees, type FeeKey, type FeeSet } from '../../../domain/fees';
import type { Currency } from '../../../domain/types';
import { CURRENCY_TEXT } from '../../components/display';
import { cx, Input } from '../../components/ui';
import { parseNumberInput } from '../../format';

export const FEE_PARTS = ['perUnit', 'minimum'] as const;
export type FeePart = (typeof FEE_PARTS)[number];

/** The section's inputs as typed. */
export type FeeTexts = Record<FeeKey, Record<FeePart, string>>;

const SIGN: Record<Currency, string> = { ILS: '₪', USD: '$' };
const splitKey = (key: FeeKey) => key.split('_') as ['STOCK' | 'OPTION', Currency];

export function feeTextsFrom(fees: AccountFees | undefined): FeeTexts {
  const text = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));
  return Object.fromEntries(
    FEE_KEYS.map((k) => [k, { perUnit: text(fees?.[k]?.perUnit), minimum: text(fees?.[k]?.minimum) }]),
  ) as FeeTexts;
}

/** The sets to save, or the paths (fees.KEY.part) whose text is not a number. Empty text = not set. */
export function feeSetsFrom(texts: FeeTexts): { fees: Record<FeeKey, FeeSet> | null; invalid: string[] } {
  const invalid: string[] = [];
  const fees = {} as Record<FeeKey, FeeSet>;
  for (const k of FEE_KEYS) {
    const set: FeeSet = { perUnit: null, minimum: null };
    for (const part of FEE_PARTS) {
      const n = parseNumberInput(texts[k][part]);
      if (n === undefined) invalid.push(`fees.${k}.${part}`);
      else set[part] = n;
    }
    fees[k] = set;
  }
  return invalid.length ? { fees: null, invalid } : { fees, invalid };
}

export function useFeeLabel() {
  const { t } = useTranslation('accounts');
  return (path: string): string | null => {
    const m = /^fees\.([A-Z]+_[A-Z]+)\.(\w+)$/.exec(path);
    if (!m) return null;
    const [instrument, currency] = splitKey(m[1] as FeeKey);
    const part = m[2] === 'perUnit' ? t(`fees.perUnit.${instrument}`) : t(`fees.col.${m[2]}`);
    return `${t(`fees.instrument.${instrument}`)} ${SIGN[currency]} — ${part}`;
  };
}

export function FeeDefaultsEditor({
  value,
  onChange,
  errorOf,
}: {
  value: FeeTexts;
  onChange: (key: FeeKey, part: FeePart, text: string) => void;
  /** Error text of a path such as fees.STOCK_USD.minimum. */
  errorOf: (path: string) => string | undefined;
}) {
  const { t } = useTranslation('accounts');
  return (
    <fieldset className="flex min-w-0 flex-col gap-2 rounded-md border border-line p-3" data-testid="account-fees">
      <legend className="px-1 text-sm font-semibold text-ink">{t('fees.title')}</legend>
      <p className="text-xs text-slate-600" data-testid="account-fees-rule">
        {t('fees.rule')}
      </p>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[auto_repeat(2,minmax(0,1fr))] sm:items-start sm:gap-x-3 sm:gap-y-2">
        {/* Column headings (tablet and up). */}
        <span className="hidden sm:block" aria-hidden="true" />
        {FEE_PARTS.map((part) => (
          <span key={part} className="hidden text-xs font-medium text-slate-600 sm:block" aria-hidden="true">
            {t(`fees.col.${part}`)}
          </span>
        ))}
        {FEE_KEYS.map((key) => {
          const [instrument, currency] = splitKey(key);
          return (
            <div
              key={key}
              className="flex flex-col gap-2 rounded-md border border-line bg-white p-2.5 sm:contents"
              role="group"
              aria-label={`${t(`fees.instrument.${instrument}`)} ${SIGN[currency]}`}
              data-testid={`account-fees-${key}`}
            >
              <span className="flex items-center gap-1.5 text-sm font-medium text-ink sm:min-h-11">
                {t(`fees.instrument.${instrument}`)}
                <span className={cx('font-semibold', CURRENCY_TEXT[currency])}>{SIGN[currency]}</span>
              </span>
              <div className="grid grid-cols-2 gap-2 sm:contents">
                {FEE_PARTS.map((part) => {
                  const path = `fees.${key}.${part}`;
                  const error = errorOf(path);
                  const label = part === 'perUnit' ? t(`fees.perUnit.${instrument}`) : t(`fees.col.${part}`);
                  return (
                    <label key={part} className="flex min-w-0 flex-col gap-1">
                      <span className="text-xs text-slate-600 sm:sr-only">{label}</span>
                      <span className="relative block" dir="ltr">
                        <span
                          className={cx('pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-sm', CURRENCY_TEXT[currency])}
                          aria-hidden="true"
                        >
                          {SIGN[currency]}
                        </span>
                        <Input
                          dir="ltr"
                          inputMode="decimal"
                          autoComplete="off"
                          className="pl-7 tabular-nums"
                          value={value[key][part]}
                          placeholder="—"
                          aria-invalid={Boolean(error)}
                          aria-label={`${t(`fees.instrument.${instrument}`)} ${SIGN[currency]} — ${label}`}
                          onChange={(e) => onChange(key, part, e.target.value)}
                          data-testid={`account-fee-${key}-${part}`}
                        />
                      </span>
                      {error && (
                        <span className="text-xs text-loss" role="alert">
                          {error}
                        </span>
                      )}
                    </label>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <p className="text-xs text-slate-500">{t('fees.explain')}</p>
    </fieldset>
  );
}
