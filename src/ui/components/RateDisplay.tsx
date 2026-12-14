// "שער דולר שקל: 1$ = 3.64 ₪" with its date, a "manual" badge while an override is active, and the
// edit button that sets the manual override (spec §5.1). The override is cleared automatically
// when a newer automatic rate arrives; the owner may also clear it here.
import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { clearManualRate, setManualRate } from '../../services/fx';
import { useAppData, useWrite } from '../app/env';
import { describeError } from '../errors';
import { formatDate, formatRate, parseNumberInput } from '../format';
import { Modal } from './Dialog';
import { Alert, Button, Field, IconButton, Input, Ltr } from './ui';

/**
 * `compact` drops the label. `header` is the app-header form (shown on every screen): the label
 * appears on a desktop and the date from the sm breakpoint up, so the top bar stays one line.
 */
export function RateDisplay({ compact = false, header = false }: { compact?: boolean; header?: boolean }) {
  const { t } = useTranslation();
  const data = useAppData();
  const rate = data?.rate ?? null;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const { run, error, setError, busy } = useWrite();

  function start() {
    setText(rate ? formatRate(rate.rate) : '');
    setError(null);
    setOpen(true);
  }

  async function save() {
    const value = parseNumberInput(text);
    if (typeof value !== 'number') {
      setError(new Error(t('rate.invalid')));
      return;
    }
    // The services resolve to void, so success is marked explicitly.
    const ok = await run(async (env) => {
      await setManualRate(env, value);
      return true;
    });
    if (ok) setOpen(false);
  }

  async function clearOverride() {
    const ok = await run(async (env) => {
      await clearManualRate(env);
      return true;
    });
    if (ok) setOpen(false);
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-sm" data-testid="rate-display">
      {!compact && <span className={header ? 'hidden text-slate-600 lg:inline' : 'text-slate-600'}>{t('rate.label')}:</span>}
      {rate ? (
        <>
          <Ltr className="font-semibold text-ink tabular-nums">{t('rate.value', { rate: formatRate(rate.rate) })}</Ltr>
          <span className={header ? 'hidden text-xs text-slate-500 sm:inline' : 'text-xs text-slate-500'}>
            <Ltr>{formatDate(rate.date)}</Ltr>
          </span>
          {rate.isManual && <span className="rounded bg-stale-bg px-1.5 text-xs font-medium text-stale">{t('rate.manual')}</span>}
        </>
      ) : (
        <span className="font-medium text-stale">{t('rate.none')}</span>
      )}
      <IconButton label={t('rate.edit')} onClick={start} data-testid="rate-edit">
        <Pencil className="size-4" />
      </IconButton>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title={t('rate.editTitle')}
        footer={
          <>
            {rate?.isManual && (
              <Button variant="ghost" onClick={() => void clearOverride()} disabled={busy}>
                {t('rate.clear')}
              </Button>
            )}
            <Button onClick={() => setOpen(false)}>{t('action.cancel')}</Button>
            <Button variant="primary" onClick={() => void save()} disabled={busy} data-testid="rate-save">
              {t('action.save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-sm text-slate-600">{t('rate.editHelp')}</p>
          <Field label={t('rate.inputLabel')}>
            {(p) => (
              <Input
                {...p}
                dir="ltr"
                inputMode="decimal"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void save()}
                autoFocus
                data-testid="rate-input"
              />
            )}
          </Field>
          {error !== null && <Alert>{describeError(error, t).message}</Alert>}
        </div>
      </Modal>
    </span>
  );
}
