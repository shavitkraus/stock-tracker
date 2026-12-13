// Add / Edit security (spec §9.8, §6.4, §6.5 simplified): the quote symbol follows ticker and
// exchange until the owner edits it; exchange OTHER = custom, manually priced security.
// Currency offers shekel and dollar only: whether a shekel security is stored in agorot (ILA)
// is kept as stored (see quoteUnitFor). Industry is a combobox of the industries in use.
import { RefreshCw } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import type { SecurityRow, SecurityType } from '../../../services/appData';
import {
  createSecurity,
  defaultQuoteSymbol,
  EXCHANGES,
  type SecurityDraft,
} from '../../../services/securities';
import { moneyCurrencyOf } from '../../../domain/money';
import type { Currency, QuoteUnit } from '../../../domain/types';
import { useAppData, useWrite } from '../../app/env';
import { useGoBack } from '../../app/navigation';
import { Alert, Button, Card, Field, Input, ScreenHeader, Select, Textarea } from '../../components/ui';
import { describeError } from '../../errors';
import { parseNumberInput } from '../../format';
import { UpdateNowStatus, useUpdateNow } from './UpdateNow';
import { convertPriceUnit, editSecurity } from '../../../services/securityEdit';
import { syncSymbolsQuietly } from '../../app/quotes';
import { distinctIndustries, quoteUnitFor } from './securityFormFields';

type Exchange = (typeof EXCHANGES)[number];
const TYPES: readonly SecurityType[] = ['STOCK', 'ETF', 'BOND', 'FUND', 'OTHER'];
const CURRENCIES: readonly Currency[] = ['USD', 'ILS'];
const US = new Set<Exchange>(['NYSE', 'NASDAQ', 'NYSE_ARCA', 'NYSE_AMERICAN']);

export function SecurityForm() {
  const { t } = useTranslation('securities');
  const { id } = useParams();
  const data = useAppData();
  if (!data) return <p>{t('common:common.loading')}</p>;
  const securityId = id === undefined ? null : Number(id);
  const security = securityId === null ? null : data.securityMap.get(securityId);
  if (securityId !== null && !security) return <Alert>{t('common:error.notFound')}</Alert>;
  const used = securityId !== null && data.transactions.some((tx) => tx.securityId === securityId);
  return <SecurityFormBody key={securityId ?? 'new'} security={security ?? null} currencyLocked={used} industries={data.securities} />;
}

interface Draft {
  name: string;
  ticker: string;
  exchange: Exchange;
  quoteSymbol: string;
  /** False while the quote symbol still follows ticker and exchange. */
  quoteTouched: boolean;
  currency: QuoteUnit;
  securityType: SecurityType;
  industry: string;
  referenceNo: string;
  manualPrice: string;
  notes: string;
}

function initialDraft(s: SecurityRow | null): Draft {
  if (!s) {
    return {
      name: '',
      ticker: '',
      exchange: 'NASDAQ',
      quoteSymbol: '',
      quoteTouched: false,
      currency: 'USD',
      securityType: 'STOCK',
      industry: '',
      referenceNo: '',
      manualPrice: '',
      notes: '',
    };
  }
  return {
    name: s.name,
    ticker: s.ticker,
    exchange: s.exchange,
    quoteSymbol: s.quoteSymbol ?? '',
    // An existing symbol that differs from the rule was set by hand: keep it.
    quoteTouched: s.quoteSymbol !== defaultQuoteSymbol(s.ticker, s.exchange, s.isCustom),
    currency: s.currency,
    securityType: s.securityType,
    industry: s.industry ?? '',
    referenceNo: s.referenceNo ?? '',
    manualPrice: s.currentPrice === null ? '' : String(s.currentPrice),
    notes: s.notes ?? '',
  };
}

function SecurityFormBody({
  security,
  currencyLocked,
  industries,
}: {
  security: SecurityRow | null;
  currencyLocked: boolean;
  industries: readonly SecurityRow[];
}) {
  const { t } = useTranslation('securities');
  const industryListId = useId();
  const industryOptions = useMemo(() => distinctIndustries(industries), [industries]);
  /** The quote unit behind "shekel": as stored for an existing security, else ILS. */
  const shekelUnit = quoteUnitFor('ILS', security?.currency);
  const goBack = useGoBack('/securities');
  const { run, error, busy } = useWrite();
  const updateNow = useUpdateNow();
  const [draft, setDraft] = useState<Draft>(() => initialDraft(security));
  const [priceError, setPriceError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ ticker: string; quoteSymbol: string } | null>(null);

  const isCustom = draft.exchange === 'OTHER';
  const described = error ? describeError(error, t) : null;
  const fieldError = (name: string) => described?.fields[name];

  function update(p: Partial<Draft>) {
    setDraft((d) => {
      const next = { ...d, ...p };
      if (p.exchange && p.exchange !== d.exchange) {
        if (US.has(p.exchange)) next.currency = 'USD';
        else if (p.exchange === 'TASE' && next.currency === 'USD') next.currency = shekelUnit;
      }
      if (currencyLocked) next.currency = d.currency;
      if (next.currency !== d.currency) {
        // The price is kept in the quote unit: ₪ ↔ agorot converts it (×100 / ÷100).
        const p = parseNumberInput(d.manualPrice);
        const converted = typeof p === 'number' ? convertPriceUnit(p, d.currency, next.currency) : null;
        if (converted !== null) next.manualPrice = String(converted);
      }
      if (!next.quoteTouched) next.quoteSymbol = defaultQuoteSymbol(next.ticker.trim(), next.exchange, false) ?? '';
      return next;
    });
  }

  async function save() {
    const price = parseNumberInput(draft.manualPrice);
    if (price === undefined) {
      setPriceError(t('error.number'));
      return;
    }
    setPriceError(null);
    const payload: SecurityDraft = {
      name: draft.name,
      ticker: draft.ticker,
      exchange: draft.exchange,
      isCustom,
      quoteSymbol: isCustom ? null : draft.quoteSymbol.trim() || null,
      currency: draft.currency,
      securityType: draft.securityType,
      industry: draft.industry.trim() || null,
      referenceNo: draft.referenceNo.trim() || null,
      notes: draft.notes.trim() || null,
    };
    const ok = await run(async (env) => {
      if (security) {
        const changed = price !== null && (price !== security.currentPrice || payload.currency !== security.currency);
        await editSecurity(env, security.id, payload, changed ? price : null);
      } else {
        await createSecurity(env, payload, { manualPrice: price });
      }
      await syncSymbolsQuietly(env);
      return true;
    });
    if (!ok) return;
    // §6.5, simplified: the price of a new automatically priced security comes with the next update.
    if (!security && payload.quoteSymbol) setCreated({ ticker: draft.ticker.trim(), quoteSymbol: payload.quoteSymbol });
    else goBack();
  }

  if (created) {
    return (
      <div className="mx-auto flex max-w-xl flex-col gap-3">
        <ScreenHeader title={t('created.title')} />
        <Alert kind="info">
          <span data-testid="security-created-info">{t('created.message', { ticker: created.ticker })}</span>
        </Alert>
        <UpdateNowStatus requested={updateNow.requested} />
        <div className="flex justify-end gap-2">
          <Button onClick={() => updateNow.startFor(created.quoteSymbol)} disabled={updateNow.busy} data-testid="security-created-update">
            <RefreshCw className={updateNow.busy ? 'size-4 animate-spin' : 'size-4'} />
            {t('common:action.updateNow')}
          </Button>
          <Button variant="primary" onClick={goBack} data-testid="security-created-done">
            {t('created.done')}
          </Button>
        </div>
      </div>
    );
  }

  const priceLabel = draft.currency === 'ILA' ? t('fields.manualPriceIla') : t('fields.manualPrice');

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-3">
      <ScreenHeader title={security ? t('editTitle') : t('newTitle')} />
      <Card>
        <form
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {described?.message && <Alert className="sm:col-span-2">{described.message}</Alert>}
          <Field label={t('fields.name')} error={fieldError('name')} className="sm:col-span-2">
            {(p) => <Input {...p} value={draft.name} onChange={(e) => update({ name: e.target.value })} autoFocus data-testid="security-name" />}
          </Field>
          <Field label={t('fields.ticker')} error={fieldError('ticker')}>
            {(p) => <Input {...p} dir="ltr" value={draft.ticker} onChange={(e) => update({ ticker: e.target.value.toUpperCase() })} data-testid="security-ticker" />}
          </Field>
          <Field label={t('fields.exchange')} error={fieldError('exchange')} hint={isCustom ? t('hint.custom') : undefined}>
            {(p) => (
              <Select {...p} value={draft.exchange} onChange={(e) => update({ exchange: e.target.value as Exchange })} data-testid="security-exchange">
                {EXCHANGES.map((x) => (
                  <option key={x} value={x}>
                    {t(`common:exchange.${x}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {!isCustom && (
            <Field label={t('fields.quoteSymbol')} error={fieldError('quoteSymbol')} hint={t('hint.quoteSymbol')}>
              {(p) => (
                <Input
                  {...p}
                  dir="ltr"
                  value={draft.quoteSymbol}
                  onChange={(e) => update({ quoteSymbol: e.target.value, quoteTouched: true })}
                  data-testid="security-quote-symbol"
                />
              )}
            </Field>
          )}
          <Field label={t('fields.currency')} error={fieldError('currency')} hint={currencyLocked ? t('hint.currencyLocked') : undefined}>
            {(p) => (
              <Select
                {...p}
                value={moneyCurrencyOf(draft.currency)}
                disabled={currencyLocked}
                onChange={(e) => update({ currency: quoteUnitFor(e.target.value as Currency, shekelUnit) })}
                data-testid="security-currency"
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {t(`currency.${c}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('fields.securityType')} error={fieldError('securityType')}>
            {(p) => (
              <Select {...p} value={draft.securityType} onChange={(e) => update({ securityType: e.target.value as SecurityType })} data-testid="security-type">
                {TYPES.map((x) => (
                  <option key={x} value={x}>
                    {t(`common:securityType.${x}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('fields.industry')} error={fieldError('industry')} hint={t('hint.industry')}>
            {(p) => (
              <>
                <Input
                  {...p}
                  list={industryListId}
                  autoComplete="off"
                  value={draft.industry}
                  onChange={(e) => update({ industry: e.target.value })}
                  data-testid="security-industry"
                />
                <datalist id={industryListId}>
                  {industryOptions.map((x) => (
                    <option key={x} value={x} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
          <Field label={t('fields.referenceNo')} error={fieldError('referenceNo')}>
            {(p) => <Input {...p} dir="ltr" value={draft.referenceNo} onChange={(e) => update({ referenceNo: e.target.value })} data-testid="security-reference" />}
          </Field>
          <Field label={priceLabel} error={priceError ?? fieldError('price') ?? fieldError('manualPrice')}>
            {(p) => (
              <Input
                {...p}
                dir="ltr"
                inputMode="decimal"
                value={draft.manualPrice}
                onChange={(e) => update({ manualPrice: e.target.value })}
                data-testid="security-price"
              />
            )}
          </Field>
          <Field label={t('fields.notes')} error={fieldError('notes')} className="sm:col-span-2">
            {(p) => <Textarea {...p} value={draft.notes} onChange={(e) => update({ notes: e.target.value })} data-testid="security-notes" />}
          </Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button onClick={goBack}>{t('common:action.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={busy} data-testid="security-save">
              {t('common:action.save')}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
