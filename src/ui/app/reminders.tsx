// Reminders (spec §7.9): checked on app open and every 15 minutes while open — tasks due, stop
// orders within 5 days of expiry or triggered, watchlist alerts reached. Shown as menu badges and
// in the bell's notification centre; with the owner's permission also as browser notifications
// (only while the app is open: a static app cannot notify when closed).
import * as Popover from '@radix-ui/react-popover';
import { Bell, BellRing } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Link } from 'react-router-dom';
import { create } from 'zustand';
import { nowInJerusalem } from '../../domain/dates';
import { optionBrokerName } from '../../domain/options';
import { accountsInScope } from '../../domain/portfolio';
import { computeReminders, OPTION_EXPIRY_DAYS_KEY, optionExpiryDays, reminderCounts, type Reminder, type ReminderArea } from '../../domain/reminders';
import type { AppData } from '../../services/appData';
import { PriceDisplay } from '../components/display';
import { cx, Ltr } from '../components/ui';
import { formatDate } from '../format';
import { useAppData } from './env';
import { useIsLeader } from './instanceRole';
import { useUi } from './uiStore';

export const REMINDER_INTERVAL_MS = 15 * 60_000;

/** "Today" in Israel, re-read every 15 minutes so reminders follow the clock. */
function useTicker(): string {
  const [today, setToday] = useState(() => nowInJerusalem().date);
  useEffect(() => {
    const id = setInterval(() => setToday(nowInJerusalem().date), REMINDER_INTERVAL_MS);
    return () => clearInterval(id);
  }, []);
  return today;
}

export function remindersFor(data: AppData, today: string, optionDays: number | null): Reminder[] {
  return computeReminders({
    tasks: data.tasks,
    watchlist: data.watchlist,
    transactions: data.transactions,
    securities: data.securityMap,
    options: data.options,
    optionExpiryDays: optionDays,
    today,
    // Same scope as "All accounts" on the screens: active accounts only (§8.4).
    accountIds: accountsInScope(data.accounts, 'ALL'),
  });
}

interface RemindersState {
  reminders: Reminder[];
  counts: Record<ReminderArea, number>;
  /** Sum of the menu counts (an order both triggered and expiring counts once). */
  total: number;
}

const EMPTY: RemindersState = { reminders: [], counts: { tasks: 0, stopLoss: 0, watchlist: 0, options: 0 }, total: 0 };
const RemindersContext = createContext<RemindersState>(EMPTY);

/** Computes the reminders once for the whole shell; recomputed when data changes and every 15 minutes. */
export function RemindersProvider({ children }: { children: ReactNode }) {
  const data = useAppData();
  const today = useTicker();
  const optionDays = optionExpiryDays(useUi((s) => s.saved[OPTION_EXPIRY_DAYS_KEY]));
  const value = useMemo<RemindersState>(() => {
    if (!data) return EMPTY;
    const reminders = remindersFor(data, today, optionDays);
    const counts = reminderCounts(reminders);
    return { reminders, counts, total: counts.tasks + counts.stopLoss + counts.watchlist + counts.options };
  }, [data, today, optionDays]);
  return <RemindersContext.Provider value={value}>{children}</RemindersContext.Provider>;
}

export const useReminders = (): RemindersState => useContext(RemindersContext);

type Permission = NotificationPermission | 'unsupported';

/** Browser-notification permission, shared by the bell and the notifier. */
export const useNotificationPermission = create<{ permission: Permission; request: () => Promise<void> }>((set) => ({
  permission: typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  request: async () => {
    if (typeof Notification === 'undefined') return;
    // Older Safari resolves to undefined: read the property afterwards.
    const result = await Notification.requestPermission();
    set({ permission: result ?? Notification.permission });
  },
}));

/** Where a reminder leads. */
export function reminderLink(r: Reminder): string {
  switch (r.kind) {
    case 'TASK_DUE':
      return `/tasks/${r.refId}`;
    case 'WATCH_REACHED':
      return `/watchlist/${r.refId}`;
    case 'OPTION_EXPIRING':
      return `/options/${r.refId}`;
    default:
      return '/stop-loss';
  }
}

/** One-line plain text of a reminder (browser notifications and accessible names). */
export function reminderText(r: Reminder, data: AppData, t: TFunction): string {
  const sec = data.securityMap.get(r.securityId);
  const ticker = sec?.ticker ?? '?';
  const date = r.date ? formatDate(r.date) : '';
  switch (r.kind) {
    case 'TASK_DUE': {
      const task = data.tasks.find((k) => k.id === r.refId);
      return t('reminders.taskDue', { ticker, date, description: task?.description ?? '' });
    }
    case 'ORDER_EXPIRING':
      return date ? t('reminders.orderExpiring', { ticker, date }) : t('reminders.orderExpiringNoDate', { ticker });
    case 'ORDER_TRIGGERED':
      return t('reminders.orderTriggered', { ticker });
    case 'WATCH_REACHED':
      return t('reminders.watchReached', { ticker });
    case 'OPTION_EXPIRING': {
      const o = data.options.find((x) => x.id === r.refId);
      return t('reminders.optionExpiring', { name: o ? optionBrokerName(ticker, o.expiryDate, o.strike, o.optionType) : ticker, date });
    }
  }
}

const notified = new Set<string>();

/**
 * Raises a browser notification once per reminder per app session, when permitted. Only the leader
 * tab raises them (src/db/tabs.ts), so several open tabs do not notify twice; the tag lets the OS
 * replace a repeat after a new leader takes over.
 */
export function useBrowserNotifications(): void {
  const { t } = useTranslation();
  const data = useAppData();
  const { reminders } = useReminders();
  const permission = useNotificationPermission((s) => s.permission);
  const leader = useIsLeader();
  useEffect(() => {
    // Re-runs when permission is granted, so pending reminders are raised at once.
    if (!data || permission !== 'granted' || !leader) return;
    for (const r of reminders) {
      if (notified.has(r.key)) continue;
      notified.add(r.key);
      try {
        new Notification(t('appName'), { body: reminderText(r, data, t), tag: r.key });
      } catch {
        // Some browsers (e.g. Chrome on Android) only allow notifications from a service worker.
      }
    }
  }, [reminders, data, t, permission, leader]);
}

function Badge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span className={cx('inline-flex min-w-5 items-center justify-center rounded-full bg-loss px-1 text-xs font-semibold text-white', className)}>
      {count > 99 ? '99+' : count}
    </span>
  );
}

/** Menu badge for an area ("stopLoss", "watchlist", "tasks"). */
export function NavBadge({ area }: { area: string }) {
  const { counts } = useReminders();
  const { t } = useTranslation();
  const count = area in counts ? counts[area as ReminderArea] : 0;
  if (count <= 0) return null;
  return (
    <span className="ms-auto" aria-label={t('reminders.badge', { count })}>
      <Badge count={count} />
    </span>
  );
}

function ReminderLine({ r, data, onNavigate }: { r: Reminder; data: AppData; onNavigate: () => void }) {
  const { t } = useTranslation();
  const sec = data.securityMap.get(r.securityId);
  const account = r.accountId !== null ? data.accountMap.get(r.accountId) : undefined;
  const tone = r.kind === 'ORDER_TRIGGERED' ? 'text-red-700' : r.kind === 'ORDER_EXPIRING' || r.kind === 'OPTION_EXPIRING' ? 'text-amber-700' : 'text-slate-700';
  let detail: React.ReactNode = null;
  if (r.kind === 'TASK_DUE') detail = data.tasks.find((k) => k.id === r.refId)?.description;
  if (r.kind === 'OPTION_EXPIRING') {
    const o = data.options.find((x) => x.id === r.refId);
    if (o) detail = <Ltr>{optionBrokerName(sec?.ticker ?? '?', o.expiryDate, o.strike, o.optionType)}</Ltr>;
  }
  if (r.kind === 'ORDER_TRIGGERED' || r.kind === 'ORDER_EXPIRING') {
    const order = data.transactions.find((x) => x.id === r.refId);
    if (order && sec) {
      detail = (
        <span className="inline-flex flex-wrap gap-1">
          {t('reminders.stopPrice')}: <PriceDisplay price={order.price} unit={sec.currency} />
          {sec.currentPrice !== null && (
            <>
              · {t('reminders.current')}: <PriceDisplay price={sec.currentPrice} unit={sec.currency} />
            </>
          )}
        </span>
      );
    }
  }
  if (r.kind === 'WATCH_REACHED') {
    const w = data.watchlist.find((x) => x.id === r.refId);
    if (w && sec) {
      detail = (
        <span className="inline-flex flex-wrap gap-1">
          {t(`reminders.direction.${w.alertDirection ?? 'ABOVE'}`)} <PriceDisplay price={w.alertPrice} unit={sec.currency} />
          {sec.currentPrice !== null && (
            <>
              · {t('reminders.current')}: <PriceDisplay price={sec.currentPrice} unit={sec.currency} />
            </>
          )}
        </span>
      );
    }
  }
  return (
    <li>
      <Link to={reminderLink(r)} onClick={onNavigate} className="flex flex-col gap-0.5 rounded px-3 py-2 text-sm hover:bg-slate-100" data-testid={`reminder-${r.key}`}>
        <span className={cx('flex flex-wrap items-center gap-x-2 font-medium', tone)}>
          <Ltr>{sec?.ticker ?? '?'}</Ltr>
          <span>{t(`reminders.kind.${r.kind}`)}</span>
          {r.date && (
            <span className="text-xs font-normal text-slate-500">
              <Ltr>{formatDate(r.date)}</Ltr>
            </span>
          )}
        </span>
        {(detail || account) && (
          <span className="text-xs text-slate-600">
            {detail}
            {account && <span className="ms-1 text-slate-500">· {account.name}</span>}
          </span>
        )}
      </Link>
    </li>
  );
}

/** Bell icon with the total count; opens the notification centre. */
export function NotificationCentre() {
  const { t } = useTranslation();
  const data = useAppData();
  const { reminders, total } = useReminders();
  const [open, setOpen] = useState(false);
  const { permission, request } = useNotificationPermission();
  const Icon = total > 0 ? BellRing : Bell;

  async function enable() {
    await request();
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          className="relative inline-flex size-11 items-center justify-center rounded-md text-slate-700 hover:bg-slate-100"
          aria-label={t('reminders.open', { count: total })}
          title={t('reminders.title')}
          data-testid="notification-bell"
        >
          <Icon className="size-5" />
          <Badge count={total} className="absolute end-0.5 top-0.5" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          sideOffset={6}
          align="end"
          collisionPadding={8}
          className="z-50 flex max-h-[70vh] w-[min(22rem,calc(100vw-1rem))] flex-col rounded-md border border-line bg-white shadow-float"
          data-testid="notification-centre"
        >
          <div className="border-b border-line px-3 py-2 font-semibold">{t('reminders.title')}</div>
          {reminders.length === 0 || !data ? (
            <p className="px-3 py-4 text-sm text-slate-500">{t('reminders.none')}</p>
          ) : (
            <ul className="min-h-0 flex-1 overflow-auto py-1">
              {reminders.map((r) => (
                <ReminderLine key={r.key} r={r} data={data} onNavigate={() => setOpen(false)} />
              ))}
            </ul>
          )}
          <div className="border-t border-line px-3 py-2 text-xs text-slate-500">
            {permission === 'default' && (
              <button type="button" className="min-h-9 text-petrol-700 hover:underline" onClick={() => void enable()} data-testid="notifications-enable">
                {t('reminders.enableBrowser')}
              </button>
            )}
            {permission === 'denied' && <span>{t('reminders.browserDenied')}</span>}
            <p>{t('reminders.whileOpen')}</p>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
