// "Account Update" (עדכון חשבון, ACCOUNT_RESET) dialog (spec §9.9): cash balances prefilled
// from the current balances, editable date and time, red confirm button with a warning icon.
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { nowInJerusalem } from '../../../domain/dates';
import type { CurrencyPair } from '../../../domain/money';
import type { Currency } from '../../../domain/types';
import type { AccountRow } from '../../../services/appData';
import { accountUpdate } from '../../../services/transactions';
import { useWrite } from '../../app/env';
import { Modal } from '../../components/Dialog';
import { Alert, Button, Field, Input, Textarea } from '../../components/ui';
import { describeError } from '../../errors';
import { parseNumberInput } from '../../format';

export function AccountUpdateDialog({
  account,
  cash,
  onClose,
  onDone,
}: {
  account: AccountRow;
  cash: CurrencyPair;
  onClose: () => void;
  /** Called after a successful update with the balances that ended up negative (warnings). */
  onDone: (negativeCash: Partial<Record<Currency, number>>) => void;
}) {
  const { t } = useTranslation('accounts');
  const { run, error, busy } = useWrite();
  const [now] = useState(() => nowInJerusalem());
  const [ils, setIls] = useState(cash.ILS.toFixed(2));
  const [usd, setUsd] = useState(cash.USD.toFixed(2));
  const [date, setDate] = useState(now.date);
  const [time, setTime] = useState(now.time);
  const [notes, setNotes] = useState('');
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});

  const described = error ? describeError(error, t) : null;
  const fieldError = (local: string, remote: string) => localErrors[local] ?? described?.fields[remote];

  async function confirm() {
    const cashIls = parseNumberInput(ils);
    const cashUsd = parseNumberInput(usd);
    const errs: Record<string, string> = {};
    if (cashIls === null || cashIls === undefined) errs.cashIls = t('error.number');
    if (cashUsd === null || cashUsd === undefined) errs.cashUsd = t('error.number');
    if (!date) errs.date = t('common:error.required');
    if (!time) errs.time = t('common:error.required');
    setLocalErrors(errs);
    if (Object.keys(errs).length) return;
    const effects = await run((env) =>
      accountUpdate(env, account.id, { date, time, cashIls: cashIls!, cashUsd: cashUsd!, notes: notes.trim() || undefined }),
    );
    if (effects) onDone(effects.negativeCash);
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={t('update.title', { name: account.name })}
      footer={
        <>
          <Button onClick={onClose}>{t('common:action.cancel')}</Button>
          <Button variant="danger" onClick={() => void confirm()} disabled={busy} data-testid="account-update-confirm">
            <AlertTriangle className="size-4" />
            {t('update.confirm')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Alert kind="warning">{t('update.explain')}</Alert>
        {described?.message && <Alert>{described.message}</Alert>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t('fields.cashIls')} error={fieldError('cashIls', 'resetCashIls')}>
            {(p) => <Input {...p} dir="ltr" inputMode="decimal" value={ils} onChange={(e) => setIls(e.target.value)} data-testid="account-update-ils" />}
          </Field>
          <Field label={t('fields.cashUsd')} error={fieldError('cashUsd', 'resetCashUsd')}>
            {(p) => <Input {...p} dir="ltr" inputMode="decimal" value={usd} onChange={(e) => setUsd(e.target.value)} data-testid="account-update-usd" />}
          </Field>
          <Field label={t('fields.date')} error={fieldError('date', 'tradeDate')}>
            {(p) => <Input {...p} type="date" value={date} onChange={(e) => setDate(e.target.value)} data-testid="account-update-date" />}
          </Field>
          <Field label={t('fields.time')} error={fieldError('time', 'tradeTime')}>
            {(p) => <Input {...p} type="time" value={time} onChange={(e) => setTime(e.target.value)} data-testid="account-update-time" />}
          </Field>
        </div>
        <Field label={t('fields.notes')}>{(p) => <Textarea {...p} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}
