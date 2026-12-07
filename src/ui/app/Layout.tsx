// App shell: header (menu, global account filter, price status, language), navigation in the
// spec's order (§9), the quick actions "+" button on every screen (§7.10).
import * as Popover from '@radix-ui/react-popover';
import {
  ArrowLeftRight,
  Briefcase,
  ClipboardList,
  Database,
  Eye,
  FileBarChart,
  LayoutDashboard,
  Landmark,
  Layers,
  ListChecks,
  Menu,
  Plus,
  RefreshCw,
  Settings,
  ShieldAlert,
  Tags,
  X,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { loadAppData } from '../../services/appData';
import { AccountSelect } from '../components/filters';
import { cx } from '../components/ui';
import { formatShortDateTime } from '../format';
import { BackupReminderBanner } from './backupReminder';
import { APP_DATA_KEY, useEnv } from './env';
import { useOptionExpiry } from './optionExpiry';
import { useQuotes, useQuotesPolling } from './quotes';
import { useStrategyCatalogSync } from './strategyCatalogSync';
import { NavBadge, NotificationCentre, RemindersProvider, useBrowserNotifications } from './reminders';
import { RateDisplay } from '../components/RateDisplay';
import { useUi } from './uiStore';

interface NavItem {
  to: string;
  key: string;
  icon: ComponentType<{ className?: string }>;
}

export const NAV: NavItem[] = [
  { to: '/', key: 'dashboard', icon: LayoutDashboard },
  { to: '/portfolio', key: 'portfolio', icon: Briefcase },
  { to: '/transactions', key: 'transactions', icon: ArrowLeftRight },
  { to: '/stop-loss', key: 'stopLoss', icon: ShieldAlert },
  { to: '/options', key: 'options', icon: Layers },
  { to: '/watchlist', key: 'watchlist', icon: Eye },
  { to: '/tasks', key: 'tasks', icon: ListChecks },
  { to: '/reports', key: 'reports', icon: FileBarChart },
  { to: '/securities', key: 'securities', icon: Tags },
  { to: '/accounts', key: 'accounts', icon: Landmark },
  { to: '/data', key: 'data', icon: Database },
  { to: '/settings', key: 'settings', icon: Settings },
];

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation();
  return (
    <nav aria-label={t('nav.menu')}>
      <ul className="flex flex-col gap-0.5 p-2">
        {NAV.map(({ to, key, icon: Icon }) => (
          <li key={to}>
            <NavLink
              to={to}
              end={to === '/'}
              onClick={onNavigate}
              className={({ isActive }) =>
                cx(
                  'flex min-h-11 items-center gap-3 rounded-md px-3 text-sm',
                  isActive ? 'bg-blue-50 font-medium text-blue-700' : 'text-slate-700 hover:bg-slate-100',
                )
              }
            >
              <Icon className="size-4 shrink-0" />
              {t(`nav.${key}`)}
              <NavBadge area={key} />
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** "Prices updated dd/MM HH:mm": amber after 3 hours, red after 24 (spec §6.4). */
function QuotesIndicator() {
  const { t } = useTranslation();
  const { generatedAt, busy, waitingSeconds } = useQuotes();
  const navigate = useNavigate();
  if (busy) {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-slate-600" role="status">
        <RefreshCw className="size-3.5 animate-spin" />
        {waitingSeconds !== null ? t('quotes.updatingFor', { seconds: waitingSeconds }) : t('quotes.updating')}
      </span>
    );
  }
  const age = generatedAt ? Date.now() - new Date(generatedAt).getTime() : Infinity;
  const color = age > 24 * 3_600_000 ? 'text-red-600' : age > 3 * 3_600_000 ? 'text-amber-600' : 'text-slate-600';
  const title = age > 24 * 3_600_000 ? t('quotes.veryStale') : age > 3 * 3_600_000 ? t('quotes.stale') : undefined;
  return (
    <button
      type="button"
      className={cx('text-xs underline-offset-2 hover:underline', color)}
      title={title}
      onClick={() => navigate('/settings#quotes')}
      data-testid="quotes-indicator"
    >
      {generatedAt ? t('quotes.status', { when: formatShortDateTime(generatedAt) }) : t('quotes.never')}
    </button>
  );
}

function QuickActions() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };
  const items: [string, string][] = [
    ['addTransaction', '/transactions/new'],
    ['addSecurity', '/securities/new'],
    ['addTask', '/tasks/new'],
    ['updatePrices', '/prices'],
  ];
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={t('quick.open')}
          title={t('quick.open')}
          className="fixed end-4 bottom-4 z-30 inline-flex size-14 items-center justify-center rounded-full bg-blue-600 text-white shadow-lg hover:bg-blue-700 md:static md:size-10 md:shadow-none"
          data-testid="quick-actions"
        >
          <Plus className="size-6 md:size-5" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={6} align="end" className="z-50 w-56 rounded-md border border-slate-200 bg-white p-1 shadow-lg">
          {items.map(([key, to]) => (
            <button
              key={key}
              type="button"
              className="flex min-h-11 w-full items-center gap-2 rounded px-3 text-start text-sm hover:bg-slate-100"
              onClick={() => go(to)}
            >
              {key === 'updatePrices' ? <ClipboardList className="size-4" /> : <Plus className="size-4" />}
              {t(`quick.${key}`)}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Shell() {
  const { t } = useTranslation();
  const env = useEnv();
  useQuotesPolling(env);
  const appData = useQuery({ queryKey: APP_DATA_KEY, queryFn: () => loadAppData(env) });
  const data = appData.data;
  const inDataArea = useLocation().pathname.startsWith('/data');
  useOptionExpiry(env, data !== undefined);
  useStrategyCatalogSync(env, data !== undefined);
  const { accountFilter, setAccountFilter, language, setLanguage } = useUi();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className="flex min-h-dvh flex-col bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <button
          type="button"
          className="inline-flex size-11 items-center justify-center rounded-md hover:bg-slate-100 lg:hidden"
          aria-label={t('nav.menu')}
          onClick={() => setMenuOpen(true)}
        >
          <Menu className="size-5" />
        </button>
        {/* The USD/ILS rate is used on every screen, so it sits in a raised box under the title (owner, 2026-12-07). */}
        <div className="flex flex-col items-start gap-1">
          <span className="font-semibold">{t('appName')}</span>
          {data && (
            <div
              className="rounded-lg border border-slate-300 bg-linear-to-b from-white to-slate-100 px-2.5 py-0.5 shadow-[0_2px_4px_rgba(15,23,42,0.15),0_4px_10px_rgba(15,23,42,0.08),inset_0_1px_0_rgba(255,255,255,0.9)]"
              data-testid="header-rate-box"
            >
              <RateDisplay header />
            </div>
          )}
        </div>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <QuotesIndicator />
          {data && <NotificationCentre />}
          {data && (
            <AccountSelect className="w-44" accounts={data.accounts} value={accountFilter} onChange={setAccountFilter} />
          )}
          <button
            type="button"
            className="min-h-11 rounded-md px-2 text-sm text-slate-600 hover:bg-slate-100"
            onClick={() => setLanguage(language === 'he' ? 'en' : 'he')}
            data-testid="language-toggle"
          >
            {language === 'he' ? t('language.en') : t('language.he')}
          </button>
          <div className="hidden md:block">
            <QuickActions />
          </div>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        <aside className="hidden w-56 shrink-0 border-e border-slate-200 bg-white lg:block">
          <NavList />
        </aside>

        {menuOpen && (
          <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true">
            <div className="absolute inset-0 bg-slate-900/40" onClick={() => setMenuOpen(false)} />
            <div className="absolute inset-y-0 start-0 w-64 max-w-[85vw] overflow-auto bg-white shadow-xl">
              <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2">
                <span className="font-semibold">{t('appName')}</span>
                <button type="button" className="inline-flex size-11 items-center justify-center rounded-md hover:bg-slate-100" aria-label={t('action.close')} onClick={() => setMenuOpen(false)}>
                  <X className="size-5" />
                </button>
              </div>
              <NavList onNavigate={() => setMenuOpen(false)} />
            </div>
          </div>
        )}

        <main className="min-w-0 flex-1 p-3 pb-24 sm:p-4 md:pb-4">
          <BackupReminderBanner />
          {/* The Data area reads the database directly, so it opens even when the business read model fails (spec §11, §15). */}
          {data || inDataArea ? (
            <Outlet />
          ) : appData.error ? (
            <div role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">
              <p>{t('error.unknown', { message: appData.error instanceof Error ? appData.error.message : String(appData.error) })}</p>
              <Link to="/data" className="mt-1 inline-flex min-h-11 items-center font-medium underline">
                {t('nav.data')}
              </Link>
            </div>
          ) : (
            <p className="text-slate-500">{t('common.loading')}</p>
          )}
        </main>
      </div>

      <div className="md:hidden">
        <QuickActions />
      </div>
    </div>
  );
}

/** Runs the browser notifier inside the reminders provider. */
function BrowserNotifier() {
  useBrowserNotifications();
  return null;
}

export function Layout() {
  return (
    <RemindersProvider>
      <BrowserNotifier />
      <Shell />
    </RemindersProvider>
  );
}
