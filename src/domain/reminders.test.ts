import { describe, expect, it } from 'vitest';
import { computeReminders, defaultAlertDirection, isTaskDue, isTaskOverdue, reminderCounts, watchAlertReached } from './reminders';
import type { Task, Tx, WatchItem } from './types';

const TODAY = '2026-12-03';

function order(id: number, p: Partial<Tx>): Tx {
  return {
    id, accountId: 1, tradeDate: '2026-11-01', tradeTime: null, type: 'STOP_LOSS', securityId: 10, quantity: 5, price: 100,
    currency: 'USD', commission: 0, otherFee: 0, amount: null, fxFromCurrency: null, fxToCurrency: null, fxFromAmount: null,
    fxToAmount: null, fxRateIlsPerUsd: null, orderExpiryDate: '2027-01-15', orderStatus: 'ACTIVE', tslRefPrice: null,
    tslStepType: null, tslStepValue: null, isOpening: false, orderIsManual: false, originOrderId: null, resetCashIls: null,
    resetCashUsd: null, ...p,
  };
}
const task = (id: number, p: Partial<Task>): Task => ({
  id, securityId: 10, accountId: null, dueDate: TODAY, description: 'x', status: 'OPEN', doneAt: null, doneNote: null, createdAt: '', ...p,
});
const watch = (id: number, p: Partial<WatchItem>): WatchItem => ({
  id, securityId: 10, addedDate: '2026-11-01', alertPrice: null, alertDirection: null, notes: null, ...p,
});

describe('watchlist alerts', () => {
  it('reaches ABOVE at or above the alert and BELOW at or below it', () => {
    expect(watchAlertReached({ alertPrice: 100, alertDirection: 'ABOVE' }, 100)).toBe(true);
    expect(watchAlertReached({ alertPrice: 100, alertDirection: 'ABOVE' }, 99.99)).toBe(false);
    expect(watchAlertReached({ alertPrice: 100, alertDirection: 'BELOW' }, 100)).toBe(true);
    expect(watchAlertReached({ alertPrice: 100, alertDirection: 'BELOW' }, 100.01)).toBe(false);
    expect(watchAlertReached({ alertPrice: null, alertDirection: 'ABOVE' }, 100)).toBe(false);
    expect(watchAlertReached({ alertPrice: 100, alertDirection: 'ABOVE' }, null)).toBe(false);
  });
  it('defaults the direction from the current price', () => {
    expect(defaultAlertDirection(120, 100)).toBe('ABOVE');
    expect(defaultAlertDirection(80, 100)).toBe('BELOW');
    expect(defaultAlertDirection(100, 100)).toBe('BELOW');
    expect(defaultAlertDirection(80, null)).toBe('ABOVE');
  });
});

describe('tasks', () => {
  it('is due on and after its date, overdue only after', () => {
    expect(isTaskDue(task(1, {}), TODAY)).toBe(true);
    expect(isTaskOverdue(task(1, {}), TODAY)).toBe(false);
    expect(isTaskOverdue(task(1, { dueDate: '2026-12-02' }), TODAY)).toBe(true);
    expect(isTaskDue(task(1, { dueDate: '2026-12-04' }), TODAY)).toBe(false);
    expect(isTaskDue(task(1, { status: 'DONE', dueDate: '2026-11-01' }), TODAY)).toBe(false);
  });
});

describe('computeReminders (§7.9)', () => {
  const securities = new Map([[10, { currentPrice: 95 }], [11, { currentPrice: 200 }]]);
  const reminders = computeReminders({
    today: TODAY,
    securities,
    accountIds: new Set([1]),
    transactions: [
      order(1, { price: 100, orderExpiryDate: '2026-12-05' }), // triggered and expiring
      order(2, { securityId: 11, price: 150, orderExpiryDate: '2026-12-08' }), // expiring only (5 days)
      order(3, { securityId: 11, price: 150, orderExpiryDate: '2026-12-09' }), // nothing
      order(4, { price: 100, orderStatus: 'EXECUTED' }), // not active
      order(6, { price: 100, orderExpiryDate: '2026-12-02' }), // past expiry: not live
      order(9, { price: 100, accountId: 2 }), // inactive account: left out
      order(5, { type: 'BUY', orderStatus: null }),
    ],
    watchlist: [watch(7, { securityId: 11, alertPrice: 180, alertDirection: 'ABOVE' }), watch(8, { alertPrice: 90, alertDirection: 'BELOW' })],
    tasks: [task(20, { dueDate: '2026-12-01' }), task(23, { accountId: 2 }), task(24, { accountId: 1, dueDate: '2026-12-02' }), task(21, { dueDate: '2026-12-10' }), task(22, { status: 'CANCELLED' })],
  });

  it('lists every reminder in order', () => {
    expect(reminders.map((r) => r.key)).toEqual(['ORDER_TRIGGERED:1', 'ORDER_EXPIRING:1', 'ORDER_EXPIRING:2', 'WATCH_REACHED:7', 'TASK_DUE:20', 'TASK_DUE:24']);
  });

  it('counts an order once per menu badge', () => {
    expect(reminderCounts(reminders)).toEqual({ stopLoss: 2, watchlist: 1, tasks: 2 });
  });
});
