// "Update now" (spec §6.4) for Securities Management. The header button refreshes every
// security; a row's action (and the button after adding a security) refreshes only that
// security: the workflow is started with its quote symbol and only its price is applied.
// Shows progress and the outcome of the run the owner started from this screen.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEnv } from '../../app/env';
import { updateNowAll, updateNowFor, useQuotes } from '../../app/quotes';
import { Alert, Ltr } from '../../components/ui';

export function useUpdateNow() {
  const env = useEnv();
  const [requested, setRequested] = useState(false);
  const busy = useQuotes((s) => s.busy);
  return {
    busy,
    requested,
    /** Every security. */
    start: () => {
      setRequested(true);
      void updateNowAll(env);
    },
    /** One security, by its quote symbol. */
    startFor: (quoteSymbol: string) => {
      setRequested(true);
      void updateNowFor(env, quoteSymbol);
    },
  };
}

/** Progress while busy; afterwards the result, error, timeout or "no repository" message. */
export function UpdateNowStatus({ requested }: { requested: boolean }) {
  const { t } = useTranslation();
  const { busy, waitingSeconds, lastResult, error, timedOut, noRepo, target } = useQuotes();
  if (busy) {
    return (
      <Alert kind="info" className="animate-pulse">
        <span data-testid="quotes-progress">
          {target ? (
            <>
              {t('quotes.updatingSymbol')} <Ltr>{target}</Ltr>
              {waitingSeconds !== null && ` (${t('quotes.seconds', { seconds: waitingSeconds })})`}
            </>
          ) : waitingSeconds !== null ? (
            t('quotes.updatingFor', { seconds: waitingSeconds })
          ) : (
            t('quotes.updating')
          )}
        </span>
      </Alert>
    );
  }
  if (!requested) return null;
  if (noRepo) return <Alert kind="warning">{t('quotes.noRepo')}</Alert>;
  if (error) return <Alert>{t('quotes.failed', { message: error })}</Alert>;
  if (timedOut) return <Alert kind="warning">{t('quotes.timeout')}</Alert>;
  if (lastResult) {
    return (
      <Alert kind={lastResult.failed ? 'warning' : 'success'}>
        <span data-testid="quotes-result">{t('quotes.updated', { updated: lastResult.updated, failed: lastResult.failed })}</span>
      </Alert>
    );
  }
  return null;
}
