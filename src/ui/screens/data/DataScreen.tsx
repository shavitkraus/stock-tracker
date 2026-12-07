// Data area (spec §11): raw access to the stored data under its own route with its own tabs —
// Tables, SQL console, Database, Audit log. It reads only through the database services, so it
// stays usable when a business screen fails.
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { cx, ScreenHeader } from '../../components/ui';

export const DATA_TABS = ['tables', 'sql', 'database', 'audit'] as const;
export type DataTab = (typeof DATA_TABS)[number];

export function DataScreen() {
  const { t } = useTranslation('dataArea');
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const segment = pathname.split('/')[2];
  const tab: DataTab = DATA_TABS.find((x) => x === segment) ?? 'tables';

  function go(next: DataTab) {
    navigate(`/data/${next}`);
    requestAnimationFrame(() => document.getElementById(`data-tab-${next}`)?.focus());
  }

  // WAI-ARIA tabs: arrows move (in RTL "next" is to the left), Home / End jump to the ends.
  function onKeyDown(e: React.KeyboardEvent) {
    const rtl = document.documentElement.dir === 'rtl';
    const i = DATA_TABS.indexOf(tab);
    let next: number | null = null;
    if (e.key === 'ArrowRight') next = i + (rtl ? -1 : 1);
    else if (e.key === 'ArrowLeft') next = i + (rtl ? 1 : -1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = DATA_TABS.length - 1;
    if (next === null) return;
    e.preventDefault();
    go(DATA_TABS[(next + DATA_TABS.length) % DATA_TABS.length]!);
  }

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="data-area">
      <ScreenHeader title={t('title')}>
        <span className="text-xs text-slate-500">{t('intro')}</span>
      </ScreenHeader>
      <div role="tablist" aria-label={t('title')} className="flex flex-wrap gap-1 border-b border-slate-200" onKeyDown={onKeyDown}>
        {DATA_TABS.map((id) => (
          <NavLink
            key={id}
            to={`/data/${id}`}
            role="tab"
            id={`data-tab-${id}`}
            aria-selected={tab === id}
            aria-controls="data-panel"
            tabIndex={tab === id ? 0 : -1}
            data-testid={`data-tab-${id}`}
            className={cx(
              '-mb-px inline-flex min-h-11 items-center border-b-2 px-3 text-sm font-medium',
              tab === id ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-600 hover:text-slate-900',
            )}
          >
            {t(`tab.${id}`)}
          </NavLink>
        ))}
      </div>
      <div role="tabpanel" id="data-panel" aria-labelledby={`data-tab-${tab}`} className="min-w-0">
        <Outlet />
      </div>
    </div>
  );
}
