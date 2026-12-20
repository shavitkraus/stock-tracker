// Add / Edit Transaction (spec §9.4): field order and behaviour per the spec; the type decides
// which fields show. Save returns to the previous screen; Add keeps the form open for the next
// entry with the same account and type.
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { accountDefaultCommission } from '../../../domain/fees';
import { moneyCurrencyOf, ZERO } from '../../../domain/money';
import { linkedStopLoss } from '../../../domain/orders';
import { otherCurrency } from '../../../domain/fx';
import type { Currency, OrderStatus, Tx, TxType } from '../../../domain/types';
import type { TxRecord } from '../../../db/repositories/rows';
import type { AppData } from '../../../services/appData';
import { ValidationError } from '../../../services/core';
import { getSetting } from '../../../services/settings';
import { saveTransaction } from '../../../services/transactions';
import { useAppData, useEnv, useWrite } from '../../app/env';
import { useGoBack } from '../../app/navigation';
import { useUi } from '../../app/uiStore';
import { CommissionDefaultNote, useAutoCommission } from '../../components/CommissionDefault';
import { feeQuantity } from '../../components/commissionRules';
import { Modal } from '../../components/Dialog';
import { Money, PriceDisplay, Quantity } from '../../components/display';
import { SecurityPicker } from '../../components/SecurityPicker';
import { Alert, Button, Card, Checkbox, Field, Input, Ltr, ScreenHeader, Select, Textarea } from '../../components/ui';
import { describeError } from '../../errors';
import { formatAmount, formatRate } from '../../format';
import { EffectNoteList } from './EffectNotes';
import {
  buildDraft,
  effectNotes,
  evalAmount,
  FORM_TYPES,
  formStateFromTx,
  fxFactor,
  fxRecalcFromRate,
  fxRecalcFromTo,
  heldOptions,
  isOrderType,
  isTradeType,
  needsHeldSecurity,
  newFormState,
  parsePrefill,
  tradeTotal,
  trailingTriggerOf,
  visibleFields,
  withTradeDate,
  withTradePrefill,
  availableQuantity,
  type PrefillTouched,
  type TradePrefillInfo,
  type EffectNote,
  type Prefill,
  type TxFormState,
} from './txForm';

const LAST_COMMISSION_KEY = ['setting', 'tx.lastCommission'] as const;

/** Passed through navigation state when "Add" reopens the form for the next entry. */
interface NextEntryState {
  flash: EffectNote[];
  accountId: number | null;
  type: TxType;
}

export function TransactionForm() {
  const { t } = useTranslation('transactions');
  const env = useEnv();
  const data = useAppData();
  const { id } = useParams();
  const location = useLocation();
  const [params] = useSearchParams();
  const lastCommission = useQuery({
    queryKey: LAST_COMMISSION_KEY,
    queryFn: async () => (await getSetting<number>(env.db, 'tx.lastCommission')) ?? null,
  });
  const prefill = useMemo(() => parsePrefill(params), [params]);

  if (!data || lastCommission.isPending) return null;
  const editingId = id !== undefined ? Number(id) : null;
  const existing = editingId !== null ? data.transactions.find((x) => x.id === editingId) : undefined;
  if (editingId !== null && !existing) {
    return (
      <div className="mx-auto max-w-2xl">
        <ScreenHeader title={t('form.editTitle')} />
        <Alert kind="error">{t('common:error.notFound')}</Alert>
      </div>
    );
  }
  const next = (location.state as NextEntryState | null) ?? null;
  return (
    <TxFormBody
      // A new location (e.g. after "Add") starts a fresh form.
      key={location.key}
      data={data}
      existing={existing ?? null}
      prefill={prefill}
      next={next}
      lastCommission={typeof lastCommission.data === 'number' ? lastCommission.data : null}
    />
  );
}

const collator = new Intl.Collator(['he', 'en'], { sensitivity: 'base' });

const EXPR_ERRORS: Record<string, string> = {
  Empty: 'empty',
  'Expected a number': 'number',
  'Missing )': 'paren',
  'Division by zero': 'divZero',
  'Unexpected character': 'unexpected',
};

/** What a trade's prefill takes from the chosen security: its current price, a sale's available quantity. */
function prefillInfo(data: AppData, s: TxFormState, editing: Pick<Tx, 'id'> | null): TradePrefillInfo {
  const security = s.securityId !== null ? data.securityMap.get(s.securityId) : undefined;
  const available =
    s.type === 'SELL' && s.accountId !== null && s.securityId !== null
      ? availableQuantity(data.transactions, s.accountId, s.securityId, editing?.id)
      : null;
  return { currentPrice: security?.currentPrice ?? null, available };
}

function TxFormBody({
  data,
  existing,
  prefill,
  next,
  lastCommission,
}: {
  data: AppData;
  existing: TxRecord | null;
  prefill: Prefill;
  next: NextEntryState | null;
  lastCommission: number | null;
}) {
  const { t } = useTranslation('transactions');
  const navigate = useNavigate();
  const goBack = useGoBack('/transactions');
  const globalAccount = useUi((s) => s.accountFilter);
  const { run, error, setError, busy } = useWrite();
  const rate = data.rate ? data.rate.rate.toNumber() : null;

  // Price and quantity typed by the owner since the last prefill (see withTradePrefill).
  const touched = useRef<PrefillTouched>({ price: existing !== null, quantity: existing !== null || (!next && prefill.quantity !== undefined) });
  const [s, setS] = useState<TxFormState>(() => {
    // An edited BUY shows its Stop Loss order, so saving updates it instead of adding another.
    if (existing) return formStateFromTx(existing, rate, existing.type === 'BUY' ? linkedStopLoss(data.transactions, existing) : null);
    const { date, time } = nowInJerusalem();
    const globalId = typeof globalAccount === 'number' && data.accountMap.get(globalAccount)?.isActive ? globalAccount : null;
    const initial = newFormState({
      today: date,
      now: time,
      accountId: next ? next.accountId : (prefill.accountId ?? globalId),
      type: next ? next.type : (prefill.type ?? 'BUY'),
      securityId: next ? null : prefill.securityId,
      quantity: next ? null : prefill.quantity,
      commission: lastCommission,
      rate,
    });
    return withTradePrefill(initial, prefillInfo(data, initial, null), touched.current, false);
  });
  const [expiryTouched, setExpiryTouched] = useState(existing !== null);
  const [slExpiryTouched, setSlExpiryTouched] = useState(false);
  // A new entry's commission follows the account's default fees until the owner types one; an
  // edited transaction keeps its stored commission (only the recalculate control changes it).
  const [commissionAuto, setCommissionAuto] = useState(existing === null);
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  const [doneNotes, setDoneNotes] = useState<EffectNote[] | null>(null);
  const dateRef = useRef<HTMLInputElement>(null);

  const set = (p: Partial<TxFormState>) => setS((prev) => ({ ...prev, ...p }));
  const isReset = s.type === 'ACCOUNT_RESET';
  const f = visibleFields(s.type);
  const security = s.securityId !== null ? data.securityMap.get(s.securityId) : undefined;
  const unit = security?.currency ?? 'USD';
  const moneyCur: Currency = moneyCurrencyOf(unit);

  const editingRef = existing ? { id: existing.id, accountId: existing.accountId, securityId: existing.securityId } : null;
  const held = useMemo(
    () => heldOptions(data.transactions, data.holdings, s.accountId, editingRef),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, s.accountId, existing],
  );
  // A short sale may be of any security.
  const mustHold = needsHeldSecurity(s.type) && !(s.type === 'SELL' && s.isShort);
  const pickerSecurities = useMemo(
    () => (mustHold ? data.securities.filter((x) => held.has(x.id)) : data.securities),
    [data.securities, held, mustHold],
  );
  const available = needsHeldSecurity(s.type) && s.securityId !== null ? (held.get(s.securityId)?.available ?? ZERO) : null;
  const sellAvgCost = s.type === 'SELL' && s.securityId !== null ? (held.get(s.securityId)?.avgCost ?? null) : null;

  // Default commission from the account's fee set for stocks in the trade's money currency.
  const feeQty = feeQuantity(s.quantity);
  const feeDefault =
    isTradeType(s.type) && s.accountId !== null && security && feeQty !== null
      ? accountDefaultCommission(data.accountFees.get(s.accountId), 'STOCK', security.currency, feeQty)
      : null;
  useAutoCommission(commissionAuto, s.commission, feeDefault, (v) => set({ commission: v }));

  // Accounts: active ones by name descending (spec §9.4), plus the transaction's own if inactive,
  // and the prefilled one (e.g. selling from an inactive account's holding in My Portfolio).
  const accountOptions = useMemo(() => {
    const list = data.accounts.filter((a) => a.isActive || a.id === existing?.accountId || a.id === prefill.accountId);
    return list.sort((a, b) => collator.compare(b.name, a.name));
  }, [data.accounts, existing, prefill.accountId]);

  const names = {
    account: (aid: number) => data.accountMap.get(aid)?.name,
    security: (sid: number) => {
      const x = data.securityMap.get(sid);
      return x ? `${x.ticker} — ${x.name}` : undefined;
    },
  };

  // ---- errors ----
  const errText = (code: string, params?: Record<string, string | number>) =>
    t([`error.${code}`, `common:error.${code}`], { ...params, defaultValue: code });

  const serverError = useMemo(() => {
    if (error === null) return null;
    const d = describeError(error, t, names);
    if (error instanceof ValidationError) {
      // Codes the common namespace does not know get this screen's wording.
      for (const issue of error.issues) {
        const own = t(`error.${issue.code}`, { ...issue.params, defaultValue: '' });
        if (issue.path && own) d.fields[issue.path] = own;
      }
      const general = error.issues.filter((i) => !i.path).map((i) => errText(i.code, i.params));
      const listed = Object.entries(d.fields).map(([path, text]) => `${t(`fields.${path}`, { defaultValue: path })}: ${text}`);
      d.message = [...general, ...listed].join(' · ');
    }
    return d;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [error, t, data]);

  const fieldError = (path: string): string | undefined => localErrors[path] ?? serverError?.fields[path];

  // ---- handlers ----
  function onAccount(value: string) {
    const accountId = value === '' ? null : Number(value);
    const nextHeld = heldOptions(data.transactions, data.holdings, accountId, editingRef);
    setS((prev) => ({
      ...prev,
      accountId,
      securityId: needsHeldSecurity(prev.type) && prev.securityId !== null && !nextHeld.has(prev.securityId) ? null : prev.securityId,
    }));
    if (accountId !== null) dateRef.current?.focus();
  }

  function onType(type: TxType) {
    setS((prev) => {
      const nextS: TxFormState = { ...prev, type };
      if (needsHeldSecurity(type) && prev.securityId !== null && !held.has(prev.securityId)) nextS.securityId = null;
      if (!visibleFields(type).security) nextS.securityId = null;
      // A trailing stop's trigger becomes the price of a plain order or sale.
      if (prev.type === 'TRAILING_STOP_LOSS' && prev.price.trim() === '') {
        const trigger = trailingTriggerOf(prev);
        if (trigger) nextS.price = trigger.toString();
      }
      // A new trade fills what is still empty from the chosen security (price, a sale's quantity).
      if (existing || !isTradeType(type)) return nextS;
      const empty: PrefillTouched = { price: nextS.price.trim() !== '', quantity: nextS.quantity.trim() !== '' };
      return withTradePrefill(nextS, prefillInfo(data, nextS, editingRef), empty, false);
    });
  }

  function onShort(isShort: boolean) {
    // Back to an ordinary sale: only a held security can stay chosen.
    setS((prev) => ({ ...prev, isShort, securityId: !isShort && prev.securityId !== null && !held.has(prev.securityId) ? null : prev.securityId }));
  }

  function onSecurity(securityId: number | null) {
    const x = securityId !== null ? data.securityMap.get(securityId) : undefined;
    // A dividend's currency follows the paying security.
    const nextS: TxFormState = { ...s, securityId, currency: s.type === 'DIVIDEND' && x ? moneyCurrencyOf(x.currency) : s.currency };
    if (securityId === null || securityId === s.securityId) {
      setS(nextS);
      return;
    }
    // Trades: price (and a sale's quantity) from the security. A different security replaces the
    // prefilled values; the first choice keeps what the owner already typed.
    const replace = s.securityId !== null;
    setS(withTradePrefill(nextS, prefillInfo(data, nextS, editingRef), touched.current, replace));
    if (replace) {
      touched.current = { price: false, quantity: false };
      // A new trade's commission follows the account's fee defaults again.
      if (!existing) setCommissionAuto(true);
    }
  }

  function commitAmount(e?: KeyboardEvent<HTMLInputElement>) {
    const a = evalAmount(s.amount);
    if (a.kind !== 'ok') return;
    const text = a.value.toString();
    if (text !== s.amount.trim()) {
      e?.preventDefault();
      set({ amount: text });
    }
  }

  async function submit(mode: 'save' | 'add') {
    const res = buildDraft(s, {
      unitOf: (sid) => data.securityMap.get(sid)?.currency,
      available,
    });
    const local: Record<string, string> = {};
    for (const [path, e] of Object.entries(res.errors)) local[path] = errText(e.code, e.params);
    setLocalErrors(local);
    if (!res.draft) {
      setError(null);
      return;
    }
    const draft = res.draft;
    const effects = await run((env) => saveTransaction(env, draft, existing?.id ?? null, res.options));
    if (!effects) return;
    const notes = effectNotes(effects);
    if (mode === 'add') {
      const state: NextEntryState = { flash: notes, accountId: s.accountId, type: isReset ? 'BUY' : s.type };
      navigate('/transactions/new', { replace: true, state });
    } else if (notes.length) {
      setDoneNotes(notes);
    } else {
      goBack();
    }
  }

  // ---- derived display ----
  const total = f.total ? tradeTotal(s.type, s.quantity, s.price, unit, s.commission, s.otherFee) : null;
  const amountEval = f.amount ? evalAmount(s.amount) : null;
  const trigger = f.trailing ? trailingTriggerOf(s) : null;
  const factor = f.fx ? fxFactor(s) : null;
  const executesOrder = existing !== null && isOrderType(existing.type) && existing.orderStatus === 'ACTIVE' && s.type === 'SELL';
  const typeOptions: readonly TxType[] = isReset ? ['ACCOUNT_RESET'] : FORM_TYPES;
  const priceLabel =
    s.type === 'STOP_LOSS'
      ? t(unit === 'ILA' ? 'fields.stopPriceAgorot' : 'fields.stopPrice')
      : t(unit === 'ILA' ? 'fields.priceAgorot' : 'fields.price');

  const agorotHint = unit === 'ILA' ? t('form.agorotHint') : undefined;
  const numInput = (
    path: keyof TxFormState,
    testId: string,
    extra?: { onChange?: (v: string) => void; placeholder?: string; hint?: ReactNode },
  ) => (
    <Field label={t(`fields.${String(path)}`)} error={fieldError(String(path))} hint={extra?.hint}>
      {(p) => (
        <Input
          {...p}
          inputMode="decimal"
          dir="ltr"
          value={String(s[path])}
          placeholder={extra?.placeholder}
          onChange={(e) => (extra?.onChange ? extra.onChange(e.target.value) : set({ [path]: e.target.value } as Partial<TxFormState>))}
          data-testid={testId}
        />
      )}
    </Field>
  );

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-3">
      <ScreenHeader title={existing ? t('form.editTitle') : t('form.addTitle')} />

      {next && (
        <Alert kind={next.flash.some((n) => n.kind === 'warning') ? 'warning' : 'success'}>
          <p data-testid="tx-saved">{t('form.savedNext')}</p>
          <EffectNoteList notes={next.flash} />
        </Alert>
      )}
      {serverError && (
        <Alert kind="error">
          <p className="font-medium">{t('common:error.title')}</p>
          <p data-testid="tx-error">{serverError.message}</p>
        </Alert>
      )}
      {Object.keys(localErrors).length > 0 && (
        <Alert kind="error">
          <p className="font-medium">{t('form.fixFields')}</p>
          <p>
            {Object.entries(localErrors)
              .map(([path, text]) => `${t(`fields.${path}`, { defaultValue: path })}: ${text}`)
              .join(' · ')}
          </p>
        </Alert>
      )}

      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit('save');
        }}
      >
        <Card className="flex flex-col gap-4">
          {/* 1. Account */}
          <Field label={t('fields.accountId')} error={fieldError('accountId')}>
            {(p) => (
              <Select {...p} value={s.accountId ?? ''} onChange={(e) => onAccount(e.target.value)} data-testid="tx-account">
                <option value="">{t('form.chooseAccount')}</option>
                {accountOptions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                    {a.isActive ? '' : ` (${t('common:filter.inactive')})`}
                  </option>
                ))}
              </Select>
            )}
          </Field>

          {/* 2. Date, time */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field label={t('fields.tradeDate')} error={fieldError('tradeDate')}>
              {(p) => (
                <Input
                  {...p}
                  ref={dateRef}
                  type="date"
                  value={s.tradeDate}
                  onChange={(e) => setS((prev) => withTradeDate(prev, e.target.value, expiryTouched, slExpiryTouched))}
                  data-testid="tx-date"
                />
              )}
            </Field>
            <Field label={isReset ? t('fields.tradeTime') : t('fields.tradeTimeOptional')} error={fieldError('tradeTime')}>
              {(p) => <Input {...p} type="time" value={s.tradeTime} onChange={(e) => set({ tradeTime: e.target.value })} data-testid="tx-time" />}
            </Field>
          </div>

          {/* 3. Type */}
          <Field label={t('fields.type')} error={fieldError('type')}>
            {(p) => (
              <Select {...p} value={s.type} disabled={isReset} onChange={(e) => onType(e.target.value as TxType)} data-testid="tx-type">
                {typeOptions.map((ty) => (
                  <option key={ty} value={ty}>
                    {t(`common:txType.${ty}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {executesOrder && (
            <Alert kind="warning">
              <span className="inline-flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                {t('form.executeWarning')}
              </span>
            </Alert>
          )}

          {s.type === 'SELL' && (
            <div className="flex flex-col gap-1">
              <Checkbox label={t('form.short')} checked={s.isShort} onChange={(e) => onShort(e.target.checked)} data-testid="tx-short" />
              {s.isShort && <p className="text-xs text-slate-500">{t('form.shortHint')}</p>}
            </div>
          )}
          {s.type === 'BUY' && (
            <div className="flex flex-col gap-1">
              <Checkbox label={t('form.transferIn')} checked={s.isOpening} onChange={(e) => set({ isOpening: e.target.checked })} data-testid="tx-opening" />
              {s.isOpening && <p className="text-xs text-slate-500">{t('form.transferInHint')}</p>}
            </div>
          )}

          {/* 4. Security */}
          {f.security && (
            <Field
              label={f.securityOptional ? t('fields.securityOptional') : t('fields.securityId')}
              error={fieldError('securityId')}
              hint={mustHold && s.accountId !== null && pickerSecurities.length === 0 ? t('form.noHoldings') : undefined}
            >
              {(p) => (
                <SecurityPicker
                  id={p.id}
                  invalid={p['aria-invalid']}
                  aria-describedby={p['aria-describedby']}
                  securities={pickerSecurities}
                  value={s.securityId}
                  onChange={onSecurity}
                  disabled={mustHold && s.accountId === null}
                  placeholder={mustHold && s.accountId === null ? t('form.accountFirst') : undefined}
                  extra={(x) => {
                    if (mustHold) {
                      const h = held.get(x.id);
                      if (!h) return null;
                      return (
                        <span className="inline-flex gap-2">
                          {h.avgCost && (
                            <span>
                              {t('form.avg')} <PriceDisplay price={h.avgCost} unit={x.currency} />
                            </span>
                          )}
                          <span>
                            {t('form.available')} <Quantity value={h.available} />
                          </span>
                        </span>
                      );
                    }
                    return x.currentPrice !== null ? <PriceDisplay price={x.currentPrice} unit={x.currency} /> : null;
                  }}
                />
              )}
            </Field>
          )}

          {/* 5. Quantity, price, currency */}
          {(f.quantity || f.price || f.currency !== 'none') && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {f.quantity && (
                <Field
                  label={t('fields.quantity')}
                  error={fieldError('quantity')}
                  hint={
                    available !== null ? (
                      <>
                        {t('form.available')} <Quantity value={available} />
                      </>
                    ) : undefined
                  }
                >
                  {(p) => (
                    <Input
                      {...p}
                      inputMode="decimal"
                      dir="ltr"
                      value={s.quantity}
                      onChange={(e) => {
                        touched.current.quantity = true;
                        set({ quantity: e.target.value });
                      }}
                      data-testid="tx-quantity"
                    />
                  )}
                </Field>
              )}
              {f.price && (
                <Field
                  label={priceLabel}
                  error={fieldError('price')}
                  hint={
                    security?.isCustom && s.type !== 'STOP_LOSS' ? (
                      t('form.customPriceHint')
                    ) : s.type === 'SELL' && sellAvgCost ? (
                      // Information only: the average buy price of the holding.
                      <span data-testid="tx-avg-buy-price">
                        {t('form.avgBuyPrice')} <PriceDisplay price={sellAvgCost} unit={unit} />
                      </span>
                    ) : undefined
                  }
                >
                  {(p) => (
                    <Input
                      {...p}
                      inputMode="decimal"
                      dir="ltr"
                      value={s.price}
                      onChange={(e) => {
                        touched.current.price = true;
                        set({ price: e.target.value });
                      }}
                      data-testid="tx-price"
                    />
                  )}
                </Field>
              )}
              {f.currency === 'derived' && (
                <Field label={t('fields.currency')}>
                  {(p) => <Input {...p} readOnly disabled value={security ? t(`common:currency.${moneyCur}`) : '—'} data-testid="tx-currency" />}
                </Field>
              )}
              {f.currency === 'select' && (
                <Field label={t('fields.currency')} error={fieldError('currency')}>
                  {(p) => (
                    <Select {...p} value={s.currency} onChange={(e) => set({ currency: e.target.value as Currency })} data-testid="tx-currency">
                      <option value="USD">{t('common:currency.USD')}</option>
                      <option value="ILS">{t('common:currency.ILS')}</option>
                    </Select>
                  )}
                </Field>
              )}
            </div>
          )}

          {/* 6. Commission, other fee */}
          {f.fees && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {numInput('commission', 'tx-commission', {
                onChange: (v) => {
                  setCommissionAuto(false);
                  set({ commission: v });
                },
                hint: feeDefault === null ? undefined : (
                  <CommissionDefaultNote
                    commission={s.commission}
                    computed={feeDefault}
                    currency={moneyCur}
                    testId="tx-commission"
                    onRecalc={() => {
                      if (feeDefault === null) return;
                      set({ commission: String(feeDefault) });
                      if (!existing) setCommissionAuto(true);
                    }}
                  />
                ),
              })}
              {numInput('otherFee', 'tx-other-fee')}
            </div>
          )}

          {/* 7. Amount (cash types, with expressions) / total (trades) */}
          {f.amount && (
            <Field
              label={t('fields.amount')}
              error={fieldError('amount')}
              hint={amountEval?.kind === 'ok' ? <Ltr>= {formatAmount(amountEval.value)}</Ltr> : t(s.type === 'TAX' || s.type === 'FEE' ? 'form.chargeHint' : 'form.amountHint')}
            >
              {(p) => (
                <>
                  <Input
                    {...p}
                    inputMode="decimal"
                    dir="ltr"
                    value={s.amount}
                    onChange={(e) => set({ amount: e.target.value })}
                    onBlur={() => commitAmount()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitAmount(e);
                    }}
                    data-testid="tx-amount"
                  />
                  {amountEval?.kind === 'error' && (
                    <div className="text-xs text-loss" role="alert" data-testid="tx-amount-error">
                      <Ltr className="font-mono whitespace-pre">
                        {s.amount.slice(0, amountEval.position)}
                        <mark className="bg-red-200 text-red-900">{s.amount[amountEval.position] ?? ' '}</mark>
                        {s.amount.slice(amountEval.position + 1)}
                      </Ltr>{' '}
                      {t(`expr.${EXPR_ERRORS[amountEval.error] ?? 'unexpected'}`, { position: amountEval.position + 1 })}
                    </div>
                  )}
                </>
              )}
            </Field>
          )}
          {f.total && (
            <ReadOnlyRow label={s.type === 'BUY' ? t('form.totalBuy') : t('form.totalSell')} testId="tx-total">
              {total ? <Money value={total} currency={moneyCur} /> : '—'}
            </ReadOnlyRow>
          )}

          {/* 8. Currency conversion */}
          {f.fx && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label={t('fields.fxFromCurrency')} error={fieldError('fxFromCurrency')}>
                {(p) => (
                  <Select
                    {...p}
                    value={s.fxFromCurrency}
                    onChange={(e) => setS((prev) => fxRecalcFromRate({ ...prev, fxFromCurrency: e.target.value as Currency }))}
                    data-testid="tx-fx-from-currency"
                  >
                    <option value="ILS">{t('common:currency.ILS')}</option>
                    <option value="USD">{t('common:currency.USD')}</option>
                  </Select>
                )}
              </Field>
              <Field label={t('fields.fxToCurrency')} error={fieldError('fxToCurrency')}>
                {(p) => <Input {...p} readOnly disabled value={t(`common:currency.${otherCurrency(s.fxFromCurrency)}`)} />}
              </Field>
              {numInput('fxFromAmount', 'tx-fx-from-amount', { onChange: (v) => setS((prev) => fxRecalcFromRate({ ...prev, fxFromAmount: v })) })}
              {numInput('fxRateIlsPerUsd', 'tx-fx-rate', { onChange: (v) => setS((prev) => fxRecalcFromRate({ ...prev, fxRateIlsPerUsd: v })) })}
              <ReadOnlyRow label={t('form.factor')} testId="tx-fx-factor">
                {factor ? <Ltr className="tabular-nums">{formatRate(factor.toDecimalPlaces(6))}</Ltr> : '—'}
              </ReadOnlyRow>
              {numInput('fxToAmount', 'tx-fx-to-amount', { onChange: (v) => setS((prev) => fxRecalcFromTo({ ...prev, fxToAmount: v })) })}
            </div>
          )}

          {/* 8. Order fields */}
          {f.order && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label={t('fields.orderExpiryDate')} error={fieldError('orderExpiryDate')}>
                {(p) => (
                  <Input
                    {...p}
                    type="date"
                    value={s.orderExpiryDate}
                    onChange={(e) => {
                      setExpiryTouched(true);
                      set({ orderExpiryDate: e.target.value });
                    }}
                    data-testid="tx-order-expiry"
                  />
                )}
              </Field>
              {existing && isOrderType(existing.type) && (
                <Field label={t('fields.orderStatus')} error={fieldError('orderStatus')}>
                  {(p) => (
                    <Select {...p} value={s.orderStatus} onChange={(e) => set({ orderStatus: e.target.value as OrderStatus })} data-testid="tx-order-status">
                      {(['ACTIVE', 'EXECUTED', 'CANCELLED'] as const).map((st) => (
                        <option key={st} value={st}>
                          {t(`common:orderStatus.${st}`)}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
              )}
              {f.trailing && (
                <>
                  {numInput('tslRefPrice', 'tx-tsl-ref', { hint: agorotHint })}
                  <Field label={t('fields.tslStepType')} error={fieldError('tslStepType')}>
                    {(p) => (
                      <Select {...p} value={s.tslStepType} onChange={(e) => set({ tslStepType: e.target.value as 'PERCENT' | 'AMOUNT' })} data-testid="tx-tsl-step-type">
                        <option value="PERCENT">{t('form.stepPercent')}</option>
                        <option value="AMOUNT">{t('form.stepAmount')}</option>
                      </Select>
                    )}
                  </Field>
                  {numInput('tslStepValue', 'tx-tsl-step-value', { hint: s.tslStepType === 'AMOUNT' ? agorotHint : undefined })}
                  <ReadOnlyRow label={t('form.trigger')} testId="tx-tsl-trigger" error={fieldError('price')}>
                    {trigger ? <PriceDisplay price={trigger} unit={unit} /> : '—'}
                  </ReadOnlyRow>
                </>
              )}
              <Checkbox
                label={t('fields.orderIsManual')}
                checked={s.orderIsManual}
                onChange={(e) => set({ orderIsManual: e.target.checked })}
                data-testid="tx-order-manual"
              />
            </div>
          )}

          {/* 8. Buy with Stop Loss */}
          {f.stopLossOnBuy && (
            <fieldset className="rounded-md border border-line p-3">
              <legend className="px-1 text-sm font-medium text-slate-700">{t('form.buyStopLoss')}</legend>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                {numInput('slPrice', 'tx-sl-price', { placeholder: t('form.optional'), hint: agorotHint })}
                <Field label={t('fields.orderExpiryDate')}>
                  {(p) => (
                    <Input
                      {...p}
                      type="date"
                      value={s.slExpiryDate}
                      onChange={(e) => {
                        setSlExpiryTouched(true);
                        set({ slExpiryDate: e.target.value });
                      }}
                      data-testid="tx-sl-expiry"
                    />
                  )}
                </Field>
                <Checkbox
                  label={t('fields.orderIsManual')}
                  checked={s.slIsManual}
                  onChange={(e) => set({ slIsManual: e.target.checked })}
                  data-testid="tx-sl-manual"
                />
              </div>
            </fieldset>
          )}

          {/* Account Update (edit only) */}
          {f.reset && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {numInput('resetCashIls', 'tx-reset-ils')}
              {numInput('resetCashUsd', 'tx-reset-usd')}
            </div>
          )}

          {/* 9. Notes */}
          <Field label={t('fields.notes')} error={fieldError('notes')}>
            {(p) => <Textarea {...p} value={s.notes} onChange={(e) => set({ notes: e.target.value })} data-testid="tx-notes" />}
          </Field>

          <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-3">
            <Button onClick={goBack} disabled={busy} data-testid="tx-cancel">
              {t('common:action.cancel')}
            </Button>
            <Button onClick={() => void submit('add')} disabled={busy} data-testid="tx-add-next" title={t('form.addHint')}>
              {t('common:action.addAnother')}
            </Button>
            <Button type="submit" variant="primary" disabled={busy} data-testid="tx-save">
              {t('common:action.save')}
            </Button>
          </div>
        </Card>
      </form>

      <Modal
        open={doneNotes !== null}
        onOpenChange={(open) => {
          if (!open) goBack();
        }}
        title={t('form.savedTitle')}
        footer={
          <Button variant="primary" onClick={goBack} data-testid="tx-effects-ok">
            {t('common:action.confirm')}
          </Button>
        }
      >
        <EffectNoteList notes={doneNotes ?? []} />
      </Modal>
    </div>
  );
}

function ReadOnlyRow({ label, children, testId, error }: { label: string; children: ReactNode; testId: string; error?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-sm font-medium text-slate-700">{label}</span>
      <div className="flex min-h-11 items-center rounded-md bg-slate-50 px-3 text-sm" data-testid={testId}>
        {children}
      </div>
      {error && (
        <div className="text-xs text-loss" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
