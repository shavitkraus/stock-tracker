// App shell (docs/DESIGN_PLAN.md "Layout"): navigation in the spec's order (§9), grouped by meaning,
// the global account filter, price status, language, and the quick actions "+" button on every
// screen (§7.10).
//   ≥ 1024 px  ink sidebar (title, grouped navigation) and a top bar with the rate box.
//   768–1023   the sidebar becomes an icon rail.
//   < 768 px   two-line top bar (menu, title, notifications / rate box, account filter), bottom
//              tab bar, "+" above it; language and price status move into the drawer.
// The account filter in the top bar is the only one in the app: every screen follows it (owner,
// 2026-12-14).
// Each control is rendered in exactly one place per breakpoint, so test ids stay unique.
import * as Popover from '@radix-ui/react-popover';
import {
  ArrowLeftRight,
  Briefcase,
  ClipboardList,
  Database,
  Eye,
  FileBarChart,
  FileUp,
  LayoutDashboard,
  Landmark,
  Layers,
  ListChecks,
  Menu,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Settings,
  ShieldAlert,
  Tags,
  X,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState, useSyncExternalStore, type ComponentType } from 'react';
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
  { to: '/import', key: 'import', icon: FileUp },
  { to: '/accounts', key: 'accounts', icon: Landmark },
  { to: '/data', key: 'data', icon: Database },
  { to: '/settings', key: 'settings', icon: Settings },
];

/** Navigation groups that encode meaning; together they hold NAV in its order. */
const NAV_GROUPS: { key: string; items: string[] }[] = [
  { key: 'overview', items: ['dashboard', 'portfolio'] },
  { key: 'trading', items: ['transactions', 'stopLoss', 'options', 'watchlist', 'tasks'] },
  { key: 'records', items: ['reports', 'securities', 'import', 'accounts'] },
  { key: 'system', items: ['data', 'settings'] },
];

/** The four daily screens of the phone tab bar; "More" opens the drawer with the rest. */
const TAB_KEYS = ['dashboard', 'portfolio', 'transactions', 'options'];

const navItem = (key: string) => NAV.find((n) => n.key === key)!;


function subscribeMedia(query: string) {
  return (onChange: () => void) => {
    const mql = window.matchMedia(query);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  };
}

function useMediaQuery(query: string): boolean {
  const subscribe = useMemo(() => subscribeMedia(query), [query]);
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** Grouped navigation for the ink sidebar and the drawer; `rail` shows icons with labels on hover/focus. */
function NavGroups({ onNavigate, rail = false }: { onNavigate?: () => void; rail?: boolean }) {
  const { t } = useTranslation();
  return (
    <nav aria-label={t('nav.menu')} className={cx('flex flex-col', rail ? 'gap-2 px-2 py-2' : 'gap-4 px-3 py-2')}>
      {NAV_GROUPS.map((group, gi) => (
        <div key={group.key} className={cx('flex flex-col', rail && gi > 0 && 'border-t border-ink-line pt-2')}>
          <h2 id={`nav-group-${group.key}`} className={rail ? 'sr-only' : 'px-3 pb-1 text-xs font-medium text-petrol-200'}>
            {t(`nav.group.${group.key}`)}
          </h2>
          <ul className="flex flex-col gap-0.5" aria-labelledby={`nav-group-${group.key}`}>
            {group.items.map((key) => {
              const { to, icon: Icon } = navItem(key);
              const label = t(`nav.${key}`);
              return (
                <li key={to} className="group/nav relative">
                  <NavLink
                    to={to}
                    end={to === '/'}
                    onClick={onNavigate}
                    aria-label={rail ? label : undefined}
                    title={rail ? label : undefined}
                    className={({ isActive }) =>
                      cx(
                        'relative flex min-h-11 items-center rounded-md text-sm transition-colors focus-visible:outline-petrol-300',
                        // Start-edge indicator for the active item.
                        'before:absolute before:inset-y-2 before:start-0 before:w-[3px] before:rounded-full before:content-[""]',
                        rail ? 'justify-center' : 'gap-3 ps-3 pe-2',
                        isActive
                          ? 'bg-petrol/45 font-medium text-white before:bg-petrol-200'
                          : 'text-white/80 before:bg-transparent hover:bg-white/8 hover:text-white',
                      )
                    }
                  >
                    <Icon className={cx('shrink-0', rail ? 'size-5' : 'size-4')} />
                    {rail ? (
                      <span className="absolute -top-1 end-0.5">
                        <NavBadge area={key} />
                      </span>
                    ) : (
                      <>
                        <span className="min-w-0 truncate">{label}</span>
                        <NavBadge area={key} />
                      </>
                    )}
                  </NavLink>
                  {rail && (
                    // Visible label on hover and keyboard focus (the link itself carries aria-label).
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute start-full top-1/2 z-50 ms-2 hidden -translate-y-1/2 rounded-md bg-ink px-2 py-1 text-xs whitespace-nowrap text-white shadow-float ring-1 ring-white/15 group-hover/nav:block group-has-[:focus-visible]/nav:block"
                    >
                      {label}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** Bottom tab bar on phones: the four daily screens and "More". */
function TabBar({ onMore }: { onMore: () => void }) {
  const { t } = useTranslation();
  const tab = 'relative flex min-h-14 flex-col items-center justify-center gap-0.5 px-1 text-xs';
  return (
    <nav
      aria-label={t('nav.sections')}
      className="pb-safe fixed inset-x-0 bottom-0 z-30 border-t border-line bg-white/95 backdrop-blur supports-[backdrop-filter]:bg-white/90"
    >
      <ul className="grid grid-cols-5">
        {TAB_KEYS.map((key) => {
          const { to, icon: Icon } = navItem(key);
          return (
            <li key={key}>
              <NavLink
                to={to}
                end={to === '/'}
                className={({ isActive }) =>
                  cx(
                    tab,
                    'before:absolute before:inset-x-3 before:top-0 before:h-[3px] before:rounded-b-full before:content-[""]',
                    isActive ? 'font-medium text-petrol-700 before:bg-petrol' : 'text-slate-600 before:bg-transparent',
                  )
                }
              >
                <Icon className="size-5" />
                <span className="max-w-full truncate">{key === 'transactions' ? t('nav.short.transactions') : t(`nav.${key}`)}</span>
                <span className="absolute top-1 start-1/2 ms-2">
                  <NavBadge area={key} />
                </span>
              </NavLink>
            </li>
          );
        })}
        <li>
          <button type="button" className={cx(tab, 'w-full text-slate-600')} onClick={onMore} aria-haspopup="dialog">
            <MoreHorizontal className="size-5" />
            <span>{t('nav.more')}</span>
          </button>
        </li>
      </ul>
    </nav>
  );
}

/** "Prices updated dd/MM HH:mm": amber after 3 hours, red after 24 (spec §6.4). */
function QuotesIndicator({ onDark = false }: { onDark?: boolean }) {
  const { t } = useTranslation();
  const { generatedAt, busy, waitingSeconds } = useQuotes();
  const navigate = useNavigate();
  if (busy) {
    return (
      <span className={cx('inline-flex items-center gap-1 text-xs', onDark ? 'text-white/80' : 'text-slate-600')} role="status">
        <RefreshCw className="size-3.5 animate-spin" />
        {waitingSeconds !== null ? t('quotes.updatingFor', { seconds: waitingSeconds }) : t('quotes.updating')}
      </span>
    );
  }
  const age = generatedAt ? Date.now() - new Date(generatedAt).getTime() : Infinity;
  const level = age > 24 * 3_600_000 ? 'very' : age > 3 * 3_600_000 ? 'stale' : 'fresh';
  const color = {
    very: 'bg-loss-soft text-loss',
    stale: 'bg-stale-bg text-stale',
    fresh: onDark ? 'text-white/80' : 'text-slate-600',
  }[level];
  const title = level === 'very' ? t('quotes.veryStale') : level === 'stale' ? t('quotes.stale') : undefined;
  return (
    <button
      type="button"
      className={cx(
        'inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-xs whitespace-nowrap underline-offset-2 hover:underline md:min-h-9',
        color,
      )}
      title={title}
      onClick={() => navigate('/settings#quotes')}
      data-testid="quotes-indicator"
    >
      {/* A dot as well as the colour, so staleness is not shown by colour alone (the title explains it). */}
      {level !== 'fresh' && <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />}
      {generatedAt ? t('quotes.status', { when: formatShortDateTime(generatedAt) }) : t('quotes.never')}
    </button>
  );
}

function QuickActions({ floating }: { floating: boolean }) {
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
          className={cx(
            'inline-flex items-center justify-center rounded-full bg-petrol text-white hover:bg-petrol-700 active:bg-petrol-800',
            floating ? 'bottom-above-tabbar fixed end-4 z-30 size-14 shadow-float' : 'size-11',
          )}
          data-testid="quick-actions"
        >
          <Plus className={floating ? 'size-6' : 'size-5'} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          sideOffset={6}
          align="end"
          collisionPadding={8}
          className="z-50 w-56 rounded-lg border border-line bg-white p-1 shadow-float"
        >
          {items.map(([key, to]) => (
            <button
              key={key}
              type="button"
              className="flex min-h-11 w-full items-center gap-2 rounded-md px-3 text-start text-sm text-ink hover:bg-petrol-50"
              onClick={() => go(to)}
            >
              {key === 'updatePrices' ? <ClipboardList className="size-4 text-petrol-700" /> : <Plus className="size-4 text-petrol-700" />}
              {t(`quick.${key}`)}
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The USD/ILS rate is used on every screen, so it sits in a raised box in the top bar (owner, 2026-12-14). */
function RateBox() {
  return (
    <div
      className="w-fit max-w-full shrink-0 rounded-lg border border-white/70 bg-linear-to-b from-white to-slate-100 px-2.5 py-0.5 text-ink shadow-raised"
      data-testid="header-rate-box"
    >
      <RateDisplay header />
    </div>
  );
}

function LanguageToggle({ onDark = false }: { onDark?: boolean }) {
  const { t } = useTranslation();
  const { language, setLanguage } = useUi();
  return (
    <button
      type="button"
      className={cx(
        'min-h-11 rounded-md px-2.5 text-sm font-medium',
        onDark ? 'text-white/85 ring-1 ring-white/20 hover:bg-white/10' : 'text-slate-700 hover:bg-petrol-50 hover:text-petrol-800 md:min-h-9',
      )}
      onClick={() => setLanguage(language === 'he' ? 'en' : 'he')}
      data-testid="language-toggle"
    >
      {language === 'he' ? t('language.en') : t('language.he')}
    </button>
  );
}

function Shell() {
  const { t } = useTranslation();
  const env = useEnv();
  useQuotesPolling(env);
  const appData = useQuery({ queryKey: APP_DATA_KEY, queryFn: () => loadAppData(env) });
  const data = appData.data;
  const { pathname } = useLocation();
  const inDataArea = pathname.startsWith('/data');
  useOptionExpiry(env, data !== undefined);
  useStrategyCatalogSync(env, data !== undefined);
  const { accountFilter, setAccountFilter } = useUi();
  const [menuOpen, setMenuOpen] = useState(false);
  const isTablet = useMediaQuery('(min-width: 48rem)');
  const isDesktop = useMediaQuery('(min-width: 64rem)');
  const isPhone = !isTablet;

  // The drawer is for phones only; close it if the window grows past the phone layout.
  useEffect(() => {
    if (!isPhone) setMenuOpen(false);
  }, [isPhone]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  return (
    <div className="flex min-h-dvh bg-mist text-ink">
      {isTablet && (
        <aside
          className={cx(
            'sticky top-0 z-30 flex h-dvh shrink-0 flex-col bg-ink text-white',
            isDesktop ? 'w-60 overflow-y-auto' : 'w-[72px]',
          )}
        >
          {isDesktop ? (
            <div className="flex h-14 shrink-0 items-center px-5">
              <span className="text-base font-semibold text-white">{t('appName')}</span>
            </div>
          ) : (
            <div className="flex h-14 items-center justify-center" aria-hidden="true">
              <span className="inline-flex size-9 items-center justify-center rounded-md bg-petrol text-sm font-semibold text-white">
                {t('appName').charAt(0)}
              </span>
            </div>
          )}
          <NavGroups rail={!isDesktop} />
        </aside>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex flex-wrap items-center gap-2 border-b border-line bg-white px-3 py-2 md:min-h-14 md:px-5">
          {isPhone && (
            <button
              type="button"
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-ink hover:bg-petrol-50"
              aria-label={t('nav.menu')}
              onClick={() => setMenuOpen(true)}
            >
              <Menu className="size-5" />
            </button>
          )}
          {isPhone && <span className="min-w-0 truncate font-semibold text-ink">{t('appName')}</span>}
          {isTablet && data && <RateBox />}
          <div className="ms-auto flex flex-wrap items-center justify-end gap-1.5 md:gap-2">
            {isTablet && <QuotesIndicator />}
            {data && <NotificationCentre />}
            {isTablet && data && (
              // Select is w-full by default, so the width sits on a wrapper.
              <div className="w-40 shrink-0 lg:w-44">
                <AccountSelect accounts={data.accounts} value={accountFilter} onChange={setAccountFilter} />
              </div>
            )}
            {isTablet && <LanguageToggle />}
            {isTablet && <QuickActions floating={false} />}
          </div>
          {isPhone && data && (
            <div className="flex basis-full items-center gap-2">
              <RateBox />
              <div className="min-w-0 flex-1">
                <AccountSelect accounts={data.accounts} value={accountFilter} onChange={setAccountFilter} />
              </div>
            </div>
          )}
        </header>

        {/* The dashboard fills the window on a desktop, so main is a column there (forms rely on block layout). */}
        <main className={cx('min-w-0 flex-1 p-3 sm:p-4', pathname === '/' ? 'lg:flex lg:flex-col' : 'lg:p-6', isPhone ? 'pb-tabbar' : pathname !== '/' && 'pb-6')}>
          <BackupReminderBanner />
          {/* The Data area reads the database directly, so it opens even when the business read model fails (spec §11, §15). */}
          {data || inDataArea ? (
            <Outlet />
          ) : appData.error ? (
            <div role="alert" className="rounded-md border border-red-200 bg-loss-soft px-3 py-2 text-sm text-red-800">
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

      {isPhone && (
        <>
          <TabBar onMore={() => setMenuOpen(true)} />
          <QuickActions floating />
        </>
      )}

      {menuOpen && (
        <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={t('nav.menu')}>
          <div className="absolute inset-0 bg-ink/45" onClick={() => setMenuOpen(false)} />
          <div className="absolute inset-y-0 start-0 flex w-72 max-w-[85vw] flex-col overflow-auto bg-ink pb-[env(safe-area-inset-bottom)] text-white shadow-float">
            <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2">
              <span className="font-semibold">{t('appName')}</span>
              <button
                type="button"
                className="inline-flex size-11 items-center justify-center rounded-md text-white/85 hover:bg-white/10 focus-visible:outline-petrol-300"
                aria-label={t('action.close')}
                onClick={() => setMenuOpen(false)}
              >
                <X className="size-5" />
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-y border-ink-line px-4 py-3">
              <QuotesIndicator onDark />
              <LanguageToggle onDark />
            </div>
            <NavGroups onNavigate={() => setMenuOpen(false)} />
          </div>
        </div>
      )}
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
