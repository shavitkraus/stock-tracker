// Reports (דוחות, spec §9.10): (a) Security Activity and (b) Buy–Sell Pairs, one tab each.
// Stocks only: options have their own P/L on the options screen (owner, SPEC_ADDENDUM D.5).
import { useTranslation } from 'react-i18next';
import { Navigate, NavLink, useNavigate, useParams } from 'react-router-dom';
import { cx, ScreenHeader } from '../../components/ui';
import { ActivityReport } from './activity/ActivityReport';
import { PairsReport } from './pairs/PairsReport';

export const REPORT_TABS = ['activity', 'pairs'] as const;
export type ReportTab = (typeof REPORT_TABS)[number];

export function ReportsScreen() {
  const { t } = useTranslation('reports');
  const { tab } = useParams();
  const navigate = useNavigate();
  if (!REPORT_TABS.includes(tab as ReportTab)) return <Navigate to="/reports/activity" replace />;

  // Arrow keys move between tabs (WAI-ARIA tabs pattern); in RTL "next" is to the left.
  function onKeyDown(e: React.KeyboardEvent) {
    const rtl = document.documentElement.dir === 'rtl';
    const step = e.key === 'ArrowRight' ? (rtl ? -1 : 1) : e.key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
    if (!step) return;
    e.preventDefault();
    const i = REPORT_TABS.indexOf(tab as ReportTab);
    const next = REPORT_TABS[(i + step + REPORT_TABS.length) % REPORT_TABS.length]!;
    navigate(`/reports/${next}`);
    requestAnimationFrame(() => document.getElementById(`report-tab-${next}`)?.focus());
  }

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('title')} />
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-slate-200" onKeyDown={onKeyDown}>
        {REPORT_TABS.map((id) => (
          <NavLink
            key={id}
            to={`/reports/${id}`}
            role="tab"
            id={`report-tab-${id}`}
            aria-selected={tab === id}
            aria-controls="report-panel"
            tabIndex={tab === id ? 0 : -1}
            data-testid={`report-tab-${id}`}
            className={cx(
              '-mb-px inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium',
              tab === id ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-600 hover:text-slate-900',
            )}
          >
            {t(`tab.${id}`)}
          </NavLink>
        ))}
      </div>
      <div role="tabpanel" id="report-panel" aria-labelledby={`report-tab-${tab}`}>{tab === 'activity' ? <ActivityReport /> : <PairsReport />}</div>
    </div>
  );
}
