// Add / Edit watchlist item (spec §9.6): date added, security, alert price in the security's
// quote unit (agorot for ILA), direction (automatic = chosen from the current price), notes.
// `?security=<id>` prefills the security.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams, useSearchParams } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { defaultAlertDirection } from '../../../domain/reminders';
import type { AlertDirection, WatchItem } from '../../../domain/types';
import type { AppData } from '../../../services/appData';
import { createWatchItem, updateWatchItem, type WatchDraft } from '../../../services/watchlist';
import { useAppData, useWrite } from '../../app/env';
import { useGoBack } from '../../app/navigation';
import { PriceDisplay } from '../../components/display';
import { SecurityPicker } from '../../components/SecurityPicker';
import { Alert, Button, Card, Field, Input, Ltr, ScreenHeader, Select, Textarea } from '../../components/ui';
import { describeError } from '../../errors';
import { formatPrice, parseNumberInput } from '../../format';
import { idParam, rememberSavedWatchItem } from './watchList';

export function WatchForm() {
  const { t } = useTranslation('watchlist');
  const { id } = useParams();
  const [params] = useSearchParams();
  const data = useAppData();
  if (!data) return <p>{t('common:common.loading')}</p>;
  const itemId = id === undefined ? null : Number(id);
  const item = itemId === null ? null : data.watchlist.find((w) => w.id === itemId);
  if (itemId !== null && !item) {
    return (
      <div className="mx-auto max-w-xl">
        <ScreenHeader title={t('editTitle')} />
        <Alert>{t('common:error.notFound')}</Alert>
      </div>
    );
  }
  const prefill = idParam(params.get('security'));
  const securityId = item ? item.securityId : prefill !== null && data.securityMap.has(prefill) ? prefill : null;
  // Keyed so that switching between items resets the form.
  return <WatchFormBody key={itemId ?? `new-${prefill ?? ''}`} data={data} item={item ?? null} initialSecurityId={securityId} />;
}

function WatchFormBody({ data, item, initialSecurityId }: { data: AppData; item: WatchItem | null; initialSecurityId: number | null }) {
  const { t } = useTranslation('watchlist');
  const goBack = useGoBack('/watchlist');
  const { run, error, busy } = useWrite();
  const [draft, setDraft] = useState({
    addedDate: item?.addedDate ?? nowInJerusalem().date,
    securityId: initialSecurityId,
    alertPrice: item?.alertPrice === null || item?.alertPrice === undefined ? '' : String(item.alertPrice),
    direction: (item?.alertDirection ?? '') as AlertDirection | '',
    notes: item?.notes ?? '',
  });
  const [localErrors, setLocalErrors] = useState<Record<string, string>>({});
  const set = <K extends keyof typeof draft>(key: K, value: (typeof draft)[K]) => setDraft((d) => ({ ...d, [key]: value }));

  const security = draft.securityId !== null ? data.securityMap.get(draft.securityId) : undefined;
  const unit = security?.currency ?? null;
  const current = security?.currentPrice ?? null;
  const parsedAlert = parseNumberInput(draft.alertPrice);
  const autoDirection = typeof parsedAlert === 'number' ? defaultAlertDirection(parsedAlert, current) : null;

  const described = error ? describeError(error, t) : null;
  const fieldError = (name: string) => localErrors[name] ?? described?.fields[name];

  async function save() {
    const errors: Record<string, string> = {};
    if (draft.securityId === null) errors.securityId = t('common:error.required');
    if (!draft.addedDate) errors.addedDate = t('common:error.required');
    if (parsedAlert === undefined) errors.alertPrice = t('error.number');
    else if (parsedAlert !== null && parsedAlert <= 0) errors.alertPrice = t('common:error.positive');
    setLocalErrors(errors);
    if (Object.keys(errors).length > 0) return;

    const payload: WatchDraft = {
      securityId: draft.securityId!,
      addedDate: draft.addedDate,
      alertPrice: parsedAlert ?? null,
      alertDirection: parsedAlert === null || draft.direction === '' ? null : draft.direction,
      notes: draft.notes.trim() || null,
    };
    const savedId = await run(async (env) => {
      if (item) {
        await updateWatchItem(env, item.id, payload);
        return item.id;
      }
      return createWatchItem(env, payload);
    });
    if (savedId !== undefined) {
      rememberSavedWatchItem(savedId);
      goBack();
    }
  }

  return (
    <div className="mx-auto flex max-w-xl flex-col gap-3">
      <ScreenHeader title={item ? t('editTitle') : t('newTitle')} />
      <Card>
        <form
          className="flex flex-col gap-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {described?.message && <Alert>{described.message}</Alert>}
          <Field label={t('fields.addedDate')} error={fieldError('addedDate')}>
            {(p) => <Input {...p} type="date" className="sm:w-48" value={draft.addedDate} onChange={(e) => set('addedDate', e.target.value)} data-testid="watch-date" />}
          </Field>
          <Field label={t('fields.securityId')} error={fieldError('securityId')}>
            {(p) => (
              <SecurityPicker
                id={p.id}
                invalid={p['aria-invalid']}
                aria-describedby={p['aria-describedby']}
                securities={data.securities}
                value={draft.securityId}
                onChange={(v) => set('securityId', v)}
                autoFocus={!item && initialSecurityId === null}
              />
            )}
          </Field>
          <Field
            label={unit ? t('fields.alertPriceIn', { unit: t(`unit.${unit}`) }) : t('fields.alertPrice')}
            error={fieldError('alertPrice')}
            hint={unit === 'ILA' && typeof parsedAlert === 'number' ? <PriceDisplay price={parsedAlert} unit="ILA" /> : t('hint.alertOptional')}
          >
            {(p) => (
              <Input
                {...p}
                dir="ltr"
                inputMode="decimal"
                className="sm:w-48"
                value={draft.alertPrice}
                onChange={(e) => {
                  const text = e.target.value;
                  const next = parseNumberInput(text);
                  // A chosen direction that no longer fits the new price would fire at once:
                  // go back to automatic (the owner can pick again).
                  setDraft((d) => ({
                    ...d,
                    alertPrice: text,
                    direction: d.direction !== '' && typeof next === 'number' && d.direction !== defaultAlertDirection(next, current) ? '' : d.direction,
                  }));
                }}
                data-testid="watch-alert"
              />
            )}
          </Field>
          <Field label={t('fields.alertDirection')} error={fieldError('alertDirection')}>
            {(p) => (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Select
                  {...p}
                  className="sm:w-48"
                  value={draft.direction}
                  onChange={(e) => set('direction', e.target.value as AlertDirection | '')}
                  disabled={parsedAlert === null}
                  data-testid="watch-direction"
                >
                  <option value="">
                    {autoDirection ? t('direction.autoIs', { direction: t(`direction.${autoDirection}`) }) : t('direction.auto')}
                  </option>
                  <option value="ABOVE">{t('direction.ABOVE')}</option>
                  <option value="BELOW">{t('direction.BELOW')}</option>
                </Select>
                {security && (
                  <span className="text-sm text-slate-600" data-testid="watch-current">
                    {t('currentPrice')}:{' '}
                    {current === null ? (
                      t('common:price.never')
                    ) : unit === 'ILA' ? (
                      <>
                        <Ltr>{formatPrice(current)}</Ltr> {t('unit.ILA')} (<PriceDisplay price={current} unit="ILA" />)
                      </>
                    ) : (
                      <PriceDisplay price={current} unit={security.currency} />
                    )}
                  </span>
                )}
              </div>
            )}
          </Field>
          <Field label={t('fields.notes')} error={fieldError('notes')}>
            {(p) => <Textarea {...p} value={draft.notes} onChange={(e) => set('notes', e.target.value)} data-testid="watch-notes" />}
          </Field>
          <div className="flex justify-end gap-2">
            <Button onClick={goBack}>{t('common:action.cancel')}</Button>
            <Button type="submit" variant="primary" disabled={busy} data-testid="watch-save">
              {t('common:action.save')}
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
