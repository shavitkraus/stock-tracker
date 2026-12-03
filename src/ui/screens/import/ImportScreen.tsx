// Import screen (spec §12, SPEC_ADDENDUM §B, §C, §D.5): the existing system's securities file and
// transactions file, and the list of past imports with Undo.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppData } from '../../app/env';
import { Alert, cx, ScreenHeader } from '../../components/ui';
import { ImportBatches } from './ImportBatches';
import { SecuritiesImport } from './SecuritiesImport';
import { NS } from './shared';
import { TransactionsImport } from './TransactionsImport';

const TABS = ['securities', 'transactions', 'history'] as const;
type Tab = (typeof TABS)[number];

export function ImportScreen() {
  const { t } = useTranslation(NS);
  const data = useAppData();
  const [tab, setTab] = useState<Tab>('securities');
  if (!data) return null;
  return (
    <div className="flex flex-col gap-4">
      <ScreenHeader title={t('title')} />
      <Alert kind="info">{t('order')}</Alert>
      <div role="tablist" className="flex flex-wrap gap-1 border-b border-slate-200">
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
              tab === id ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-600 hover:text-slate-900',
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
        {tab === 'history' && <ImportBatches />}
      </div>
    </div>
  );
}
