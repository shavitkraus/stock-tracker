// "Close" (SPEC_ADDENDUM §D.2): the opposite trade for the whole quantity, recorded on the same
// option. Asks for the close date (default today), optional time (default now), price and commission (default:
// the account's default option fees, else the commission used last), and previews the cash
// effect and the realised P/L.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { nowInJerusalem } from '../../../domain/dates';
import { accountDefaultCommission, feeCurrencyOf } from '../../../domain/fees';
import { optionCloseCash } from '../../../domain/options';
import type { ServiceEnv } from '../../../services/core';
import { closeOption, OPTION_LAST_COMMISSION } from '../../../services/options';
import { getSetting } from '../../../services/settings';
import { useAppData, useEnv, useWrite } from '../../app/env';
import { CommissionDefaultNote, useAutoCommission } from '../../components/CommissionDefault';
import { Modal } from '../../components/Dialog';
import { Money, PriceDisplay, Quantity } from '../../components/display';
import { Alert, Button, Field, Input, Ltr } from '../../components/ui';
import { describeError } from '../../errors';
import { parseNumberInput } from '../../format';
import { closeDateBounds, closeDateIssue, closePreviewPl } from './optionForm';
import type { OptionRow } from './optionRows';
import { PlMoney } from './PlMoney';

/** The commission used last on an option, else on a trade (spec §9.4), else null. */
export async function lastOptionCommission(env: ServiceEnv): Promise<number | null> {
  const own = await getSetting<number>(env.db, OPTION_LAST_COMMISSION);
  if (typeof own === 'number') return own;
  const tx = await getSetting<number>(env.db, 'tx.lastCommission');
  return typeof tx === 'number' ? tx : null;
}

export function CloseOptionDialog({
  row,
  accountName,
  onClose,
  onDone,
}: {
  row: OptionRow;
  accountName: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('options');
  const env = useEnv();
  const { run, error, busy } = useWrite();
  const o = row.option;
  const [today] = useState(() => nowInJerusalem().date);
  const bounds = closeDateBounds(o, today);
  const [date, setDate] = useState(bounds.initial);
  const [time, setTime] = useState(() => nowInJerusalem().time);
  const [price, setPrice] = useState('');
  const [commission, setCommission] = useState('');
  const [touched, setTouched] = useState(false);
  // The closing trade's commission follows the account's default option fees until typed.
  const [commissionAuto, setCommissionAuto] = useState(true);
  const data = useAppData();
  const underlyingUnit = data?.securityMap.get(o.underlyingSecurityId)?.currency;
  const feeDefault = underlyingUnit ? accountDefaultCommission(data?.accountFees.get(o.accountId), 'OPTION', underlyingUnit, o.quantity) : null;
  const feeCurrency = feeCurrencyOf(underlyingUnit ?? 'USD');
  useAutoCommission(commissionAuto, commission, feeDefault, setCommission);

  useEffect(() => {
    let live = true;
    void lastOptionCommission(env).then((v) => {
      if (live && v !== null) setCommission((cur) => (cur === '' ? String(v) : cur));
    });
    return () => {
      live = false;
    };
  }, [env]);

  const priceValue = parseNumberInput(price);
  const commissionValue = commission.trim() === '' ? 0 : parseNumberInput(commission);
  const priceNum = typeof priceValue === 'number' && priceValue >= 0 ? priceValue : null;
  const commissionNum = typeof commissionValue === 'number' && commissionValue >= 0 ? commissionValue : null;
  const commissionOk = commissionNum !== null;
  const dateIssue = closeDateIssue(date, o, today);
  const dateValid = dateIssue === null;
  const dateError = !touched || dateValid ? undefined : dateIssue === 'required' ? t('close.dateRequired') : t(`common:error.${dateIssue}`);
  const priceError = touched
    ? priceValue === null
      ? t('close.priceRequired')
      : priceValue === undefined
        ? t('common:error.number')
        : priceValue < 0
          ? t('common:error.not_negative')
          : undefined
    : undefined;
  const commissionError = touched && !commissionOk ? (commissionValue === undefined ? t('common:error.number') : t('common:error.not_negative')) : undefined;

  const preview =
    priceNum !== null && commissionNum !== null
      ? {
          cash: optionCloseCash({ quantity: o.quantity, closePrice: priceNum, closeCommission: commissionNum }),
          pl: closePreviewPl(o, priceNum, commissionNum),
        }
      : null;

  const described = error ? describeError(error, t) : null;

  async function submit() {
    setTouched(true);
    if (!dateValid || priceNum === null || commissionNum === null) return;
    const ok = await run(async (e) => {
      await closeOption(e, o.id, { date, time: time || null, price: priceNum, commission: commissionNum });
      return true;
    });
    if (ok) onDone();
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={t('close.title')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('common:action.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy} data-testid="option-close-confirm">
            {t('close.confirm')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3 text-sm"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p>{t('close.intro')}</p>
        <Alert kind="info">
          <span data-testid="option-close-opposite">{t(`close.opposite.${o.side}`, { count: Math.abs(o.quantity) })}</span>
        </Alert>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-slate-50 p-3">
          <dt className="text-slate-500">{t('close.option')}</dt>
          <dd>
            <Ltr className="font-medium">{row.name}</Ltr>
          </dd>
          <dt className="text-slate-500">{t('close.account')}</dt>
          <dd>
            <Ltr>{accountName}</Ltr>
          </dd>
          <dt className="text-slate-500">{t('close.quantity')}</dt>
          <dd>
            <Quantity value={o.quantity} />
          </dd>
          <dt className="text-slate-500">{t('close.openPrice')}</dt>
          <dd>
            <PriceDisplay price={o.openPrice} unit="USD" />
          </dd>
        </dl>
        <div className="flex flex-wrap gap-3">
          <Field label={t('close.date')} error={dateError}>
            {(p) => <Input {...p} type="date" className="w-44" value={date} min={bounds.min} max={bounds.max} onChange={(e) => setDate(e.target.value)} data-testid="option-close-date" />}
          </Field>
          <Field label={t('close.time')}>
            {(p) => <Input {...p} type="time" className="w-32" value={time} onChange={(e) => setTime(e.target.value)} data-testid="option-close-time" />}
          </Field>
        </div>
        <div className="flex flex-wrap gap-3">
          <Field label={t('close.price')} error={priceError}>
            {(p) => (
              <Input
                {...p}
                dir="ltr"
                inputMode="decimal"
                className="w-36"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                autoFocus
                data-testid="option-close-price"
              />
            )}
          </Field>
          <Field
            label={t('close.commission')}
            error={commissionError}
            hint={
              feeDefault === null ? undefined : (
                <CommissionDefaultNote
                  commission={commission}
                  computed={feeDefault}
                  currency={feeCurrency}
                  testId="option-close-commission"
                  onRecalc={() => {
                    setCommission(String(feeDefault));
                    setCommissionAuto(true);
                  }}
                />
              )
            }
          >
            {(p) => (
              <Input
                {...p}
                dir="ltr"
                inputMode="decimal"
                className="w-32"
                value={commission}
                onChange={(e) => {
                  setCommissionAuto(false);
                  setCommission(e.target.value);
                }}
                data-testid="option-close-commission"
              />
            )}
          </Field>
        </div>
        {preview && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md border border-line p-3" data-testid="option-close-preview">
            <dt className="text-slate-500">{t('close.cash')}</dt>
            <dd>
              <Money value={preview.cash} currency="USD" />
            </dd>
            <dt className="text-slate-500">{t('close.plPreview')}</dt>
            <dd>
              <PlMoney value={preview.pl} className="font-semibold" />
            </dd>
          </dl>
        )}
        {described && (
          <Alert kind="error">
            {t('close.failed')}: {described.message}
          </Alert>
        )}
      </form>
    </Modal>
  );
}
