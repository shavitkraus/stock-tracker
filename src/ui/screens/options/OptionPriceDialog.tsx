// "Update price" of an open option (SPEC_ADDENDUM §D.7): option prices are entered by hand only.
// The price replaced becomes the previous price, against which the daily change is measured.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { setOptionLastPrice } from '../../../services/options';
import { useWrite } from '../../app/env';
import { Modal } from '../../components/Dialog';
import { DateTimeCell, PriceDisplay } from '../../components/display';
import { Alert, Button, Field, Input, Ltr } from '../../components/ui';
import { describeError } from '../../errors';
import { parseNumberInput } from '../../format';
import type { OptionRow } from './optionRows';

export function OptionPriceDialog({ row, onClose, onDone }: { row: OptionRow; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation('options');
  const { run, error, busy } = useWrite();
  const o = row.option;
  const [price, setPrice] = useState(o.lastPrice === null || o.lastPrice === undefined ? '' : String(o.lastPrice));
  const [touched, setTouched] = useState(false);

  const value = parseNumberInput(price);
  const priceError = !touched
    ? undefined
    : value === null
      ? t('price.required')
      : value === undefined
        ? t('common:error.number')
        : value < 0
          ? t('common:error.not_negative')
          : undefined;
  const described = error ? describeError(error, t) : null;

  async function save(next: number | null) {
    const ok = await run(async (env) => {
      await setOptionLastPrice(env, o.id, next);
      return true;
    });
    if (ok) onDone();
  }

  function submit() {
    setTouched(true);
    if (typeof value === 'number' && value >= 0) void save(value);
  }

  return (
    <Modal
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={t('price.title')}
      footer={
        <>
          {o.lastPrice !== null && o.lastPrice !== undefined && (
            <Button onClick={() => void save(null)} disabled={busy} className="me-auto" data-testid="option-price-clear">
              {t('price.clear')}
            </Button>
          )}
          <Button onClick={onClose} disabled={busy}>
            {t('common:action.cancel')}
          </Button>
          <Button variant="primary" onClick={submit} disabled={busy} data-testid="option-price-save">
            {t('price.save')}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3 text-sm"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <p className="text-slate-600">{t('price.intro')}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-slate-50 p-3">
          <dt className="text-slate-500">{t('close.option')}</dt>
          <dd>
            <Ltr className="font-medium">{row.brokerName}</Ltr>
          </dd>
          <dt className="text-slate-500">{t('price.current')}</dt>
          <dd data-testid="option-price-current">
            {o.lastPrice === null || o.lastPrice === undefined ? t('price.none') : <PriceDisplay price={o.lastPrice} unit="USD" />}
          </dd>
          {o.prevPrice !== null && o.prevPrice !== undefined && (
            <>
              <dt className="text-slate-500">{t('price.previous')}</dt>
              <dd>
                <PriceDisplay price={o.prevPrice} unit="USD" />
              </dd>
            </>
          )}
          {o.lastPriceAt && (
            <>
              <dt className="text-slate-500">{t('price.updatedAt')}</dt>
              <dd>
                <DateTimeCell iso={o.lastPriceAt} />
              </dd>
            </>
          )}
        </dl>
        <Field label={t('price.last')} error={priceError}>
          {(p) => (
            <Input
              {...p}
              dir="ltr"
              inputMode="decimal"
              className="w-36"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              autoFocus
              data-testid="option-price-input"
            />
          )}
        </Field>
        {described && (
          <Alert kind="error">
            {t('price.failed')}: {described.message}
          </Alert>
        )}
      </form>
    </Modal>
  );
}
