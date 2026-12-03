// Reminders (spec §7.9): tasks due, stop orders expiring within 5 days or triggered, watchlist
// alerts reached. Pure: the UI recomputes them on open and every 15 minutes.
import { orderDisplayStatus } from './orders';
import { ORDER_TYPES, type AlertDirection, type Security, type Task, type Tx, type WatchItem } from './types';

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

export type ReminderKind = 'TASK_DUE' | 'ORDER_EXPIRING' | 'ORDER_TRIGGERED' | 'WATCH_REACHED';

export interface Reminder {
  /** Stable identity, e.g. "ORDER_TRIGGERED:12", used to notify once per reminder. */
  key: string;
  kind: ReminderKind;
  /** Task, order (transaction) or watchlist id. */
  refId: number;
  securityId: number;
  accountId: number | null;
  /** Due date or expiry, when there is one. */
  date: string | null;
}

/** Menu areas that show a badge. */
export type ReminderArea = 'tasks' | 'stopLoss' | 'watchlist';

export const reminderArea = (kind: ReminderKind): ReminderArea =>
  kind === 'TASK_DUE' ? 'tasks' : kind === 'WATCH_REACHED' ? 'watchlist' : 'stopLoss';

const ORDER_SET: ReadonlySet<string> = new Set(ORDER_TYPES);

export interface ReminderInput {
  tasks: readonly Task[];
  watchlist: readonly WatchItem[];
  transactions: readonly Tx[];
  securities: ReadonlyMap<number, Pick<Security, 'currentPrice'>>;
  today: string;
  /** Accounts whose orders and tasks count (the active ones, as "All accounts" means, §8.4). Tasks without an account always count. */
  accountIds: ReadonlySet<number>;
}

/**
 * Every reminder that applies now, ordered: triggered orders, expiring orders, alerts reached,
 * tasks due (each by date). An order both triggered and expiring yields two reminders.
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

  const rank: Record<ReminderKind, number> = { ORDER_TRIGGERED: 0, ORDER_EXPIRING: 1, WATCH_REACHED: 2, TASK_DUE: 3 };
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.refId - b.refId);
}

/** Count of reminders per menu area, for the badges. */
export function reminderCounts(reminders: readonly Reminder[]): Record<ReminderArea, number> {
  const counts: Record<ReminderArea, number> = { tasks: 0, stopLoss: 0, watchlist: 0 };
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
