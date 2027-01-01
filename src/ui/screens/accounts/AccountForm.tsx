// Add / Edit account (spec §9.9): name, trading environment, colour, active flag, notes, and the
// default fees the trade forms fill the commission from (owner request, 2026-12-07).
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import type { AccountFees } from '../../../domain/fees';
import type { AccountRow } from '../../../services/appData';
import { createAccount, updateAccount, type AccountDraft } from '../../../services/accounts';
import { useAppData, useWrite } from '../../app/env';
import { useGoBack } from '../../app/navigation';
import { Alert, Button, Card, Checkbox, Field, Input, ScreenHeader, Textarea } from '../../components/ui';
import { describeError } from '../../errors';
import { FeeDefaultsEditor, feeSetsFrom, feeTextsFrom, useFeeLabel, type FeeTexts } from './FeeDefaultsEditor';

export function AccountForm() {
  const { t } = useTranslation('accounts');
  const { id } = useParams();
  const data = useAppData();
  if (!data) return <p>{t('common:common.loading')}</p>;
  const accountId = id === undefined ? null : Number(id);
  const account = accountId === null ? null : data.accountMap.get(accountId);
  if (accountId !== null && !account) return <Alert>{t('common:error.notFound')}</Alert>;
  // Keyed so that switching between accounts resets the form.
  return <AccountFormBody key={accountId ?? 'new'} account={account ?? null} fees={accountId === null ? undefined : data.accountFees.get(accountId)} />;
}

function AccountFormBody({ account, fees }: { account: AccountRow | null; fees: AccountFees | undefined }) {
  const { t } = useTranslation('accounts');
  const goBack = useGoBack('/accounts');
  const { run, error, busy } = useWrite();
  const [draft, setDraft] = useState({
    name: account?.name ?? '',
    tradingPlatform: account?.tradingPlatform ?? '',
    accountNumber: account?.accountNumber ?? '',
    userNumber: account?.userNumber ?? '',
    color: account?.color ?? '#3b82f6',
    isActive: account?.isActive ?? true,
    notes: account?.notes ?? '',
  });
  const [feeTexts, setFeeTexts] = useState<FeeTexts>(() => feeTextsFrom(fees));
  const [feeInvalid, setFeeInvalid] = useState<string[]>([]);
  const set = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const feeLabel = useFeeLabel();
  const described = error ? describeError(error, t) : null;
  const fieldError = (name: string) => (feeInvalid.includes(name) ? t('common:error.number') : described?.fields[name]);
  // Field issues listed with readable names (fee paths such as fees.STOCK_USD.minimum included).
  const topMessage = (() => {
    if (feeInvalid.length) return feeInvalid.map((path) => `${feeLabel(path) ?? path}: ${t('common:error.number')}`).join(' · ');
    if (!described) return null;
    const fields = Object.entries(described.fields);
    if (!fields.length) return described.message;
    return fields.map(([path, text]) => `${feeLabel(path) ?? t(`fields.${path}`, { defaultValue: path })}: ${text}`).join(' · ');
  })();

  async function save() {
    const parsedFees = feeSetsFrom(feeTexts);
    setFeeInvalid(parsedFees.invalid);
    if (!parsedFees.fees) return;
    const payload: AccountDraft = {
      name: draft.name,
      tradingPlatform: draft.tradingPlatform.trim() || null,
      accountNumber: draft.accountNumber.trim() || null,
      userNumber: draft.userNumber.trim() || null,
      color: draft.color,
      isActive: draft.isActive,
      notes: draft.notes.trim() || null,
      fees: parsedFees.fees,
    };
    const ok = await run(async (env) => {
      if (account) await updateAccount(env, account.id, payload);
      else await createAccount(env, payload);
      return true;
    });
    if (ok) goBack();
  }

  return (
    <div className="mx-auto flex max-w-xl flex-col lg:max-w-5xl">
      <ScreenHeader title={account ? t('editTitle') : t('newTitle')} />
      <Card>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {topMessage && <Alert>{topMessage}</Alert>}
          {/* From laptop width: the details beside the fees, so the form fits the screen without scrolling. */}
          <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2 lg:grid-rows-[auto_1fr] lg:gap-x-4">
            <div className="flex min-w-0 flex-col gap-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={t('fields.name')} error={fieldError('name')}>
                  {(p) => <Input {...p} value={draft.name} onChange={(e) => set('name', e.target.value)} autoFocus data-testid="account-name" />}
                </Field>
                <Field label={t('fields.tradingPlatform')} error={fieldError('tradingPlatform')}>
                  {(p) => <Input {...p} value={draft.tradingPlatform} onChange={(e) => set('tradingPlatform', e.target.value)} data-testid="account-platform" />}
                </Field>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label={t('fields.accountNumber')} hint={t('hint.alphanumeric')} error={fieldError('accountNumber')}>
                  {(p) => (
                    <Input {...p} dir="ltr" autoComplete="off" spellCheck={false} value={draft.accountNumber} onChange={(e) => set('accountNumber', e.target.value)} data-testid="account-number" />
                  )}
                </Field>
                <Field label={t('fields.userNumber')} hint={t('hint.alphanumeric')} error={fieldError('userNumber')}>
                  {(p) => (
                    <Input {...p} dir="ltr" autoComplete="off" spellCheck={false} value={draft.userNumber} onChange={(e) => set('userNumber', e.target.value)} data-testid="account-user-number" />
                  )}
                </Field>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
                <div className="flex flex-col gap-1">
                  <Field label={t('fields.color')} error={fieldError('color')}>
                    {(p) => (
                      <Input
                        {...p}
                        type="color"
                        className="max-w-24 cursor-pointer p-1"
                        value={draft.color}
                        onChange={(e) => set('color', e.target.value)}
                        data-testid="account-color"
                      />
                    )}
                  </Field>
                  <div>
                    <Checkbox label={t('fields.isActive')} checked={draft.isActive} onChange={(e) => set('isActive', e.target.checked)} data-testid="account-active" />
                    {!draft.isActive && <p className="text-xs text-slate-500">{t('hint.inactive')}</p>}
                  </div>
                </div>
                <Field label={t('fields.notes')} error={fieldError('notes')}>
                  {(p) => <Textarea {...p} value={draft.notes} onChange={(e) => set('notes', e.target.value)} data-testid="account-notes" />}
                </Field>
              </div>
            </div>
            <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1">
              <FeeDefaultsEditor
                value={feeTexts}
                onChange={(key, part, text) => setFeeTexts((f) => ({ ...f, [key]: { ...f[key], [part]: text } }))}
                errorOf={fieldError}
              />
            </div>
            <div className="flex justify-end gap-2 self-end">
              <Button onClick={goBack}>{t('common:action.cancel')}</Button>
              <Button type="submit" variant="primary" disabled={busy} data-testid="account-save">
                {t('common:action.save')}
              </Button>
            </div>
          </div>
        </form>
      </Card>
    </div>
  );
}
