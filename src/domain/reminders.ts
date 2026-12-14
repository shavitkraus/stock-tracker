// Reminders (spec §7.9): tasks due, stop orders expiring within 5 days or triggered, watchlist
// alerts reached, open options close to their expiry (SPEC_ADDENDUM §J). Pure: the UI recomputes them on open and every 15 minutes.
import { daysBetween } from './dates';
import { orderDisplayStatus } from './orders';
import { ORDER_TYPES, type AlertDirection, type OptionPosition, type Security, type Task, type Tx, type WatchItem } from './types';

/** ABOVE: price at or above the alert; BELOW: at or below. No alert or no price: not reached. */
export function watchAlertReached(item: Pick<WatchItem, 'alertPrice' | 'alertDirection'>, currentPrice: number | null): boolean {
  if (item.alertPrice === null || currentPrice === null) return false;
  const direction = item.alertDirection ?? 'ABOVE';
  return direction === 'ABOVE' ? currentPrice >= item.alertPrice : currentPrice <= item.alertPrice;
}

/** Default direction (§9.6): ABOVE when the alert is above the current price, otherwise BELOW. */
export function defaultAlertDirection(alertPrice: number, currentPrice: number | null): AlertDirection {
  return currentPrice === null || alertPrice > currentPrice ? 'ABOVE' : 'BELOW';
}

/** An OPEN task whose due date has arrived (today or earlier). */
export const isTaskDue = (task: Pick<Task, 'status' | 'dueDate'>, today: string): boolean => task.status === 'OPEN' && task.dueDate <= today;

export const isTaskOverdue = (task: Pick<Task, 'status' | 'dueDate'>, today: string): boolean => task.status === 'OPEN' && task.dueDate < today;

export type ReminderKind = 'TASK_DUE' | 'ORDER_EXPIRING' | 'ORDER_TRIGGERED' | 'WATCH_REACHED' | 'OPTION_EXPIRING';

export interface Reminder {
  /** Stable identity, e.g. "ORDER_TRIGGERED:12", used to notify once per reminder. */
  key: string;
  kind: ReminderKind;
  /** Task, order (transaction), watchlist or option id. */
  refId: number;
  securityId: number;
  accountId: number | null;
  /** Due date or expiry, when there is one. */
  date: string | null;
}

/** Menu areas that show a badge. */
export type ReminderArea = 'tasks' | 'stopLoss' | 'watchlist' | 'options';

export const reminderArea = (kind: ReminderKind): ReminderArea =>
  kind === 'TASK_DUE' ? 'tasks' : kind === 'WATCH_REACHED' ? 'watchlist' : kind === 'OPTION_EXPIRING' ? 'options' : 'stopLoss';

/** Settings key of the days before an option's expiry from which it is reminded; null = never. */
export const OPTION_EXPIRY_DAYS_KEY = 'ui.reminders.optionExpiryDays';
export const DEFAULT_OPTION_EXPIRY_DAYS = 7;
export const MAX_OPTION_EXPIRY_DAYS = 365;

/** The stored setting made valid: a whole number of days from 0 (the expiry day only), or null (off). */
export function optionExpiryDays(stored: unknown): number | null {
  if (stored === null) return null;
  return typeof stored === 'number' && Number.isInteger(stored) && stored >= 0 && stored <= MAX_OPTION_EXPIRY_DAYS ? stored : DEFAULT_OPTION_EXPIRY_DAYS;
}

const ORDER_SET: ReadonlySet<string> = new Set(ORDER_TYPES);

export interface ReminderInput {
  tasks: readonly Task[];
  watchlist: readonly WatchItem[];
  transactions: readonly Tx[];
  securities: ReadonlyMap<number, Pick<Security, 'currentPrice'>>;
  today: string;
  options: readonly Pick<OptionPosition, 'id' | 'accountId' | 'underlyingSecurityId' | 'expiryDate' | 'closePrice'>[];
  /** Days before the expiry from which an open option is reminded; null = never. */
  optionExpiryDays: number | null;
  /** Accounts whose orders, options and tasks count (the active ones, as "All accounts" means, §8.4). Tasks without an account always count. */
  accountIds: ReadonlySet<number>;
}

/**
 * Every reminder that applies now, ordered: triggered orders, expiring orders, expiring options,
 * alerts reached, tasks due (each by date). An order both triggered and expiring yields two reminders.
 */
export function computeReminders(input: ReminderInput): Reminder[] {
  const { today } = input;
  const price = (securityId: number) => input.securities.get(securityId)?.currentPrice ?? null;
  const out: Reminder[] = [];

  for (const tx of input.transactions) {
    if (!ORDER_SET.has(tx.type) || tx.orderStatus !== 'ACTIVE' || tx.securityId === null) continue;
    if (!input.accountIds.has(tx.accountId)) continue;
    const st = orderDisplayStatus(tx, price(tx.securityId), today);
    // Past its expiry the order is no longer live (the Stop Loss screen still paints it red).
    if (st.status === 'EXPIRED') continue;
    const base = { refId: tx.id, securityId: tx.securityId, accountId: tx.accountId, date: tx.orderExpiryDate };
    if (st.triggered) out.push({ key: `ORDER_TRIGGERED:${tx.id}`, kind: 'ORDER_TRIGGERED', ...base });
    if (st.expiring) out.push({ key: `ORDER_EXPIRING:${tx.id}`, kind: 'ORDER_EXPIRING', ...base });
  }
  for (const o of input.options) {
    if (input.optionExpiryDays === null || o.closePrice !== null || !input.accountIds.has(o.accountId)) continue;
    // Past its expiry the app closes the option by itself.
    const days = daysBetween(today, o.expiryDate);
    if (days < 0 || days > input.optionExpiryDays) continue;
    out.push({ key: `OPTION_EXPIRING:${o.id}`, kind: 'OPTION_EXPIRING', refId: o.id, securityId: o.underlyingSecurityId, accountId: o.accountId, date: o.expiryDate });
  }
  for (const w of input.watchlist) {
    if (watchAlertReached(w, price(w.securityId))) {
      out.push({ key: `WATCH_REACHED:${w.id}`, kind: 'WATCH_REACHED', refId: w.id, securityId: w.securityId, accountId: null, date: w.addedDate });
    }
  }
  for (const k of input.tasks) {
    if (isTaskDue(k, today) && (k.accountId === null || input.accountIds.has(k.accountId))) {
      out.push({ key: `TASK_DUE:${k.id}`, kind: 'TASK_DUE', refId: k.id, securityId: k.securityId, accountId: k.accountId, date: k.dueDate });
    }
  }

  const rank: Record<ReminderKind, number> = { ORDER_TRIGGERED: 0, ORDER_EXPIRING: 1, OPTION_EXPIRING: 2, WATCH_REACHED: 3, TASK_DUE: 4 };
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.refId - b.refId);
}

/** Count of reminders per menu area, for the badges. */
export function reminderCounts(reminders: readonly Reminder[]): Record<ReminderArea, number> {
  const counts: Record<ReminderArea, number> = { tasks: 0, stopLoss: 0, watchlist: 0, options: 0 };
  const seenOrders = new Set<number>();
  for (const r of reminders) {
    const area = reminderArea(r.kind);
    // One order that is both triggered and expiring counts once.
    if (area === 'stopLoss') {
      if (seenOrders.has(r.refId)) continue;
      seenOrders.add(r.refId);
    }
    counts[area] += 1;
  }
  return counts;
}
