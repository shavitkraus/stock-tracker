// Import screen (spec §12, SPEC_ADDENDUM §B, §C, §D.5): the existing system's securities file and
// transactions file, the Interactive Brokers statement (§M), and the list of past imports with Undo.
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { useAppData } from '../../app/env';
import { Alert, cx, ScreenHeader } from '../../components/ui';
import { BrokerImport } from './BrokerImport';
import { ImportBatches } from './ImportBatches';
import { SecuritiesImport } from './SecuritiesImport';
import { NS } from './shared';
import { TransactionsImport } from './TransactionsImport';

const TABS = ['securities', 'transactions', 'broker', 'history'] as const;
type Tab = (typeof TABS)[number];

export function ImportScreen() {
  const { t } = useTranslation(NS);
  const data = useAppData();
  // In the address, so going back from a transaction returns to the same tab.
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((id) => id === params.get('tab')) ?? 'securities';
  const setTab = (id: Tab) => setParams({ tab: id }, { replace: true });
  if (!data) return null;
  return (
    <div className="flex flex-col gap-4">
      <ScreenHeader title={t('title')} />
      <Alert kind="info">{t('order')}</Alert>
      <div role="tablist" className="flex flex-wrap gap-1 border-b border-line">
        {TABS.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            data-testid={`import-tab-${id}`}
            className={cx(
              '-mb-px min-h-11 border-b-2 px-3 text-sm font-medium',
              tab === id ? 'border-petrol-600 text-petrol-700' : 'border-transparent text-slate-600 hover:text-slate-900',
            )}
          >
            {t(`tab.${id}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        {/* Both flows stay mounted so switching tabs keeps a preview in progress. */}
        <div hidden={tab !== 'securities'}>
          <SecuritiesImport />
        </div>
        <div hidden={tab !== 'transactions'}>
          <TransactionsImport />
        </div>
        <div hidden={tab !== 'broker'}>
          <BrokerImport />
        </div>
        {tab === 'history' && <ImportBatches />}
      </div>
    </div>
  );
}
