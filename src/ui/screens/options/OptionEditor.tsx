// Add / Edit option (SPEC_ADDENDUM §D.1–D.2): account, type, side, underlying (security picker by
// name or ticker), expiry, strike, delta, IV, contracts (sign from the side), open date and
// optional time, price, commission, strategy (or a new one), notes. Shows the generated name and
// the total live. A closed option also edits its closing fields, with the P/L recomputed.
// `?account=<id>`, `?strategy=<id>` and `?security=<id>` prefill a new option.
// (Named "Editor" because the pure form logic lives in optionForm.ts, and Windows file names
// ignore case.)
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { accountDefaultCommission, feeCurrencyOf } from '../../../domain/fees';
import type { OptionPosition } from '../../../domain/types';
import type { AppData } from '../../../services/appData';
import { createOption, OPTION_LAST_COMMISSION, updateOption } from '../../../services/options';
import { useAppData, useEnv, useWrite } from '../../app/env';
import { useGoBack } from '../../app/navigation';
import { useUi } from '../../app/uiStore';
import { CommissionDefaultNote, useAutoCommission } from '../../components/CommissionDefault';
import { feeQuantity } from '../../components/commissionRules';
import { Money, Quantity } from '../../components/display';
import { SecurityPicker } from '../../components/SecurityPicker';
import { Alert, Button, Card, Field, Input, Ltr, ScreenHeader, Select, Textarea } from '../../components/ui';
import { describeError } from '../../errors';
import { lastOptionCommission } from './CloseOptionDialog';
import { buildOptionDraft, initialOptionForm, optionPreview, type OptionFormState } from './optionForm';
import { idParam, rememberSavedOption } from './optionRows';
import { PlMoney } from './PlMoney';
import { StrategyDialog } from './StrategyDialog';
import { useCatalogText } from './catalogText';
import { strategyChoices, type StrategyChoice } from './strategyList';

/**
 * `<option>` text cannot hold a `<bdi>`: wrap the name in Unicode isolate marks (FSI … PDI) so a
 * mixed Hebrew/English name does not reorder with the text around it.
 */
const isolate = (name: string) => `⁨${name}⁩`;

type NumberField = 'strike' | 'delta' | 'iv' | 'quantity' | 'openPrice' | 'openCommission' | 'closePrice' | 'closeCommission' | 'lastPrice';

export function OptionEditor() {
  const { t } = useTranslation('options');
  const env = useEnv();
  const data = useAppData();
  const { id } = useParams();
  const [params] = useSearchParams();
  const globalAccount = useUi((s) => s.accountFilter);
  const lastCommission = useQuery({ queryKey: ['setting', OPTION_LAST_COMMISSION], queryFn: () => lastOptionCommission(env) });

  if (!data || lastCommission.isPending) return null;
  const optionId = id === undefined ? null : idParam(id);
  const option = optionId === null ? undefined : data.options.find((o) => o.id === optionId);
  if (id !== undefined && !option) {
    return (
      <div className="mx-auto max-w-2xl">
        <ScreenHeader title={t('editTitle')} />
        <Alert>{t('common:error.notFound')}</Alert>
      </div>
    );
  }

  const activeAccount = (aid: number | null) => (aid !== null && data.accountMap.get(aid)?.isActive ? aid : null);
  const activeAccounts = data.accounts.filter((a) => a.isActive);
  const prefillAccount =
    activeAccount(idParam(params.get('account'))) ??
    activeAccount(typeof globalAccount === 'number' ? globalAccount : null) ??
    (activeAccounts.length === 1 ? activeAccounts[0]!.id : null);
  const prefillStrategy = idParam(params.get('strategy'));
  const prefillSecurity = idParam(params.get('security'));
  const now = nowInJerusalem();
  const initial = initialOptionForm(option ?? null, {
    accountId: prefillAccount,
    today: now.date,
    now: now.time,
    commission: typeof lastCommission.data === 'number' ? lastCommission.data : null,
    strategyId: prefillStrategy !== null && data.strategyMap.has(prefillStrategy) ? prefillStrategy : null,
    underlyingSecurityId: prefillSecurity !== null && data.securityMap.has(prefillSecurity) ? prefillSecurity : null,
  });
  // Keyed so that switching between options (or prefills) resets the form, and so does a close
  // or expiry that lands while the form is open (the form then shows the closing fields).
  const key = option ? `${option.id}-${option.closeReason ?? 'OPEN'}` : `new-${params.toString()}`;
  return <OptionEditorBody key={key} data={data} option={option ?? null} initial={initial} />;
}

function OptionEditorBody({ data, option, initial }: { data: AppData; option: OptionPosition | null; initial: OptionFormState }) {
  const { t } = useTranslation('options');
  const goBack = useGoBack('/options');
  const { run, error, busy } = useWrite();
  const [f, setF] = useState<OptionFormState>(initial);
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  const [newStrategy, setNewStrategy] = useState(false);
  const set = (p: Partial<OptionFormState>) => setF((prev) => ({ ...prev, ...p }));
  // A new option's open commission follows the account's default fees for options until the
  // owner types one; an edited option keeps its stored commissions (recalculate control only).
  const [commissionAuto, setCommissionAuto] = useState(option === null);

  // Active accounts, plus the option's own when inactive; inactive last.
  const accounts = useMemo(() => {
    const list = data.accounts.filter((a) => a.isActive || a.id === initial.accountId);
    return [...list.filter((a) => a.isActive), ...list.filter((a) => !a.isActive)];
  }, [data.accounts, initial.accountId]);

  // Visible strategies, plus the option's own (or the prefilled one) even when hidden; the owner's
  // own strategies first, then the catalogue by level.
  const choices = useMemo(() => strategyChoices(data.strategies, initial.strategyId), [data.strategies, initial.strategyId]);
  const catalogText = useCatalogText();

  const ticker = f.underlyingSecurityId !== null ? (data.securityMap.get(f.underlyingSecurityId)?.ticker ?? null) : null;
  const preview = optionPreview(f, ticker);

  // Fee set: options in the underlying's money currency (agorot → ₪), per contract.
  const underlying = f.underlyingSecurityId !== null ? data.securityMap.get(f.underlyingSecurityId) : undefined;
  const feeQty = feeQuantity(f.quantity);
  const feeDefault =
    f.accountId !== null && underlying && feeQty !== null
      ? accountDefaultCommission(data.accountFees.get(f.accountId), 'OPTION', underlying.currency, feeQty)
      : null;
  const feeCurrency = feeCurrencyOf(underlying?.currency ?? 'USD');
  useAutoCommission(commissionAuto, f.openCommission, feeDefault, (v) => set({ openCommission: v }));
  const commissionNote = (key: 'openCommission' | 'closeCommission') =>
    feeDefault === null ? undefined : (
      <CommissionDefaultNote
        commission={f[key]}
        computed={feeDefault}
        currency={feeCurrency}
        testId={`option-${key}`}
        onRecalc={() => {
          set({ [key]: String(feeDefault) });
          if (key === 'openCommission' && !option) setCommissionAuto(true);
        }}
      />
    );

  const names = {
    account: (aid: number) => data.accountMap.get(aid)?.name,
    security: (sid: number) => data.securityMap.get(sid)?.name,
  };
  const described = error ? describeError(error, t, names) : null;
  const fieldError = (name: string) => localErrors[name] ?? described?.fields[name];

  async function save() {
    const { draft, issues } = buildOptionDraft(f);
    // The schema's issues, in the UI language (common:error.<code>).
    const errors: Record<string, string> = {};
    for (const i of issues) errors[i.path || '_'] ??= t(`common:error.${i.code}`, { defaultValue: i.message });
    setLocalErrors(errors);
    if (!draft) return;
    const savedId = await run(async (env) => {
      if (option) {
        await updateOption(env, option.id, draft);
        return option.id;
      }
      return createOption(env, draft);
    });
    if (savedId !== undefined) {
      rememberSavedOption(savedId);
      goBack();
    }
  }

  const numberInput = (key: NumberField) => (
    <Field
      label={t(`fields.${key}`)}
      error={fieldError(key)}
      hint={
        key === 'openPrice'
          ? t('hint.price')
          : key === 'lastPrice'
            ? t('hint.lastPrice')
            : key === 'quantity'
              ? t('hint.quantity')
              : key === 'openCommission' || key === 'closeCommission'
                ? commissionNote(key)
                : undefined
      }
    >
      {(p) => (
        <Input
          {...p}
          dir="ltr"
          inputMode="decimal"
          className="sm:w-40"
          value={f[key]}
          onChange={(e) => {
            const value = e.target.value;
            if (key === 'openCommission') setCommissionAuto(false);
            setF((prev) => ({ ...prev, [key]: value }) as OptionFormState);
          }}
          data-testid={`option-${key}`}
        />
      )}
    </Field>
  );

  const expired = option?.closeReason === 'EXPIRED';
  const choiceOption = (c: StrategyChoice) => (
    <option key={c.id} value={c.id} className={c.hidden ? 'text-slate-400' : undefined}>
      {isolate(c.name)}
      {c.hidden ? ` (${t('strategies.list.hidden')})` : ''}
    </option>
  );

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-3">
      <ScreenHeader title={option ? t('editTitle') : t('newTitle')} />
      <Card>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {described?.message && <Alert>{described.message}</Alert>}
          {localErrors._ && <Alert>{localErrors._}</Alert>}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t('fields.accountId')} error={fieldError('accountId')}>
              {(p) => (
                <Select
                  {...p}
                  value={f.accountId === null ? '' : String(f.accountId)}
                  onChange={(e) => set({ accountId: e.target.value === '' ? null : Number(e.target.value) })}
                  data-testid="option-account"
                >
                  <option value="">—</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id} className={a.isActive ? undefined : 'text-slate-400'}>
                      {isolate(a.name)}
                      {a.isActive ? '' : ` (${t('common:filter.inactive')})`}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label={t('fields.underlyingSecurityId')} error={fieldError('underlyingSecurityId')}>
              {(p) => (
                <>
                  <SecurityPicker
                    id={p.id}
                    invalid={p['aria-invalid']}
                    aria-describedby={p['aria-describedby']}
                    securities={data.securities}
                    value={f.underlyingSecurityId}
                    onChange={(v) => set({ underlyingSecurityId: v })}
                    autoFocus={!option && initial.underlyingSecurityId === null}
                  />
                  {underlying && (
                    // A new tab, so nothing typed in this form is lost.
                    <Link
                      to={`/securities/${underlying.id}`}
                      target="_blank"
                      className="mt-1 inline-flex items-center gap-1 text-xs text-petrol-700 hover:underline"
                      data-testid="option-open-underlying"
                    >
                      <ExternalLink className="size-3.5" aria-hidden />
                      {t('openUnderlying', { name: underlying.name })}
                    </Link>
                  )}
                </>
              )}
            </Field>
            <Field label={t('fields.action')} error={fieldError('optionType') ?? fieldError('side')}>
              {(p) => (
                <Select
                  {...p}
                  value={`${f.side}_${f.optionType}`}
                  onChange={(e) => {
                    const [side, optionType] = e.target.value.split('_') as [OptionFormState['side'], OptionFormState['optionType']];
                    set({ side, optionType });
                  }}
                  data-testid="option-action"
                >
                  {(['CALL', 'PUT'] as const).flatMap((type) =>
                    (['BUY', 'SELL'] as const).map((side) => (
                      <option key={`${side}_${type}`} value={`${side}_${type}`}>
                        {`${t(`side.${side}`)} ${t(`type.${type}`)}`}
                      </option>
                    )),
                  )}
                </Select>
              )}
            </Field>
            <Field label={t('fields.expiryDate')} error={fieldError('expiryDate')}>
              {(p) => <Input {...p} type="date" className="sm:w-48" value={f.expiryDate} onChange={(e) => set({ expiryDate: e.target.value })} data-testid="option-expiry" />}
            </Field>
            {numberInput('strike')}
            {numberInput('delta')}
            {numberInput('iv')}
            <div className="flex flex-col gap-1">
              {numberInput('quantity')}
              {preview.signedQuantity !== null && (
                <span className="text-xs text-slate-600" data-testid="option-signed-quantity">
                  {t('hint.signed')} <Quantity value={preview.signedQuantity} />
                </span>
              )}
            </div>
            {numberInput('openPrice')}
            <Field label={t('fields.openDate')} error={fieldError('openDate')}>
              {(p) => <Input {...p} type="date" className="sm:w-48" value={f.openDate} onChange={(e) => set({ openDate: e.target.value })} data-testid="option-open-date" />}
            </Field>
            <Field label={t('fields.openTime')} error={fieldError('openTime')}>
              {(p) => <Input {...p} type="time" className="sm:w-36" value={f.openTime} onChange={(e) => set({ openTime: e.target.value })} data-testid="option-open-time" />}
            </Field>
            {numberInput('openCommission')}
            {/* Manual price, meaningful for open positions only (SPEC_ADDENDUM §D.7). */}
            {!f.closed && numberInput('lastPrice')}
            <Field label={t('fields.strategyId')} error={fieldError('strategyId')}>
              {(p) => (
                <div className="flex items-center gap-2">
                  <Select
                    {...p}
                    className="min-w-0 flex-1"
                    value={f.strategyId === null ? '' : String(f.strategyId)}
                    onChange={(e) => set({ strategyId: e.target.value === '' ? null : Number(e.target.value) })}
                    data-testid="option-strategy"
                  >
                    <option value="">{t('noStrategy')}</option>
                    {choices.custom.length > 0 && (
                      <optgroup label={t('strategies.list.custom')}>{choices.custom.map(choiceOption)}</optgroup>
                    )}
                    {choices.levels.map((l) => (
                      <optgroup key={l.level} label={catalogText.level(l.level)}>
                        {l.choices.map(choiceOption)}
                      </optgroup>
                    ))}
                  </Select>
                  <Button onClick={() => setNewStrategy(true)} aria-label={t('newStrategy')} title={t('newStrategy')} data-testid="option-new-strategy">
                    <Plus className="size-4" />
                    <span className="hidden sm:inline">{t('newStrategy')}</span>
                  </Button>
                </div>
              )}
            </Field>
          </div>

          <Field label={t('fields.notes')} error={fieldError('notes')}>
            {(p) => <Textarea {...p} value={f.notes} onChange={(e) => set({ notes: e.target.value })} data-testid="option-notes" />}
          </Field>

          {f.closed && (
            <fieldset className="flex min-w-0 flex-col gap-3 rounded-md border border-line p-3" data-testid="option-close-fields">
              <legend className="px-1 text-sm font-semibold">{t('section.close')}</legend>
              <p className="text-xs text-slate-600">{expired ? t('hint.expired') : t('hint.closed')}</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={t('fields.closeDate')} error={fieldError('closeDate')}>
                  {(p) => <Input {...p} type="date" className="sm:w-48" value={f.closeDate} onChange={(e) => set({ closeDate: e.target.value })} data-testid="option-close-date" />}
                </Field>
                <Field label={t('fields.closeTime')} error={fieldError('closeTime')}>
                  {(p) => <Input {...p} type="time" className="sm:w-36" value={f.closeTime} onChange={(e) => set({ closeTime: e.target.value })} data-testid="option-close-time" />}
                </Field>
                {numberInput('closePrice')}
                {numberInput('closeCommission')}
              </div>
            </fieldset>
          )}

          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-slate-50 p-3 text-sm" data-testid="option-preview">
            <dt className="text-slate-500">{t('preview.name')}</dt>
            <dd data-testid="option-preview-name">{preview.name ? <Ltr className="font-medium">{preview.name}</Ltr> : t('preview.pending')}</dd>
            <dt className="text-slate-500">{t('preview.total')}</dt>
            <dd data-testid="option-preview-total">{preview.total ? <Money value={preview.total} currency="USD" neutral className="font-medium" /> : t('preview.pending')}</dd>
            {f.closed && (
              <>
                <dt className="text-slate-500">{t('preview.pl')}</dt>
                <dd data-testid="option-preview-pl">{preview.realisedPl ? <PlMoney value={preview.realisedPl} className="font-medium" /> : t('preview.pending')}</dd>
              </>
            )}
          </dl>

          <div className="flex justify-end gap-2">
            <Button onClick={goBack}>{t('common:action.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={busy} data-testid="option-save">
              {t('common:action.save')}
            </Button>
          </div>
        </form>
      </Card>
      {/* Outside the form: React events bubble through the dialog's portal. */}
      {newStrategy && (
        <StrategyDialog
          strategy={null}
          onClose={() => setNewStrategy(false)}
          onSaved={(sid) => {
            set({ strategyId: sid });
            setNewStrategy(false);
          }}
        />
      )}
    </div>
  );
}
