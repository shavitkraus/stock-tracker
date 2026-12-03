import { describe, expect, it } from 'vitest';
import type { Task } from '../../../domain/types';
import {
  closedDate,
  defaultClosedTaskFilters,
  defaultOpenTaskFilters,
  dueState,
  filterClosedTasks,
  filterOpenTasks,
  parseTaskPrefill,
} from './taskList';

const today = '2026-12-03';
const securities = new Map([
  [1, { name: 'Apple Inc', ticker: 'AAPL' }],
  [2, { name: 'טבע', ticker: 'TEVA' }],
]);

let nextId = 1;
const task = (p: Partial<Task>): Task => ({
  id: nextId++,
  securityId: 1,
  accountId: null,
  dueDate: today,
  description: 'Check results',
  status: 'OPEN',
  doneAt: null,
  doneNote: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  ...p,
});

describe('filterOpenTasks', () => {
  const a = task({ dueDate: '2026-12-10', accountId: 1 });
  const b = task({ dueDate: '2026-12-01', securityId: 2, accountId: 2 });
  const c = task({ dueDate: '2026-12-01', accountId: null });
  const done = task({ status: 'DONE', doneAt: '2026-12-02T08:00:00.000Z', doneNote: 'x' });
  const cancelled = task({ status: 'CANCELLED' });
  const all = [a, b, c, done, cancelled];

  it('shows open tasks only, by due date then id', () => {
    expect(filterOpenTasks(all, defaultOpenTaskFilters('ALL'), securities).map((k) => k.id)).toEqual([b.id, c.id, a.id]);
  });

  it('filters by account (no-account tasks only under all accounts) and by name or ticker', () => {
    expect(filterOpenTasks(all, defaultOpenTaskFilters(1), securities).map((k) => k.id)).toEqual([a.id]);
    expect(filterOpenTasks(all, { search: 'teva', account: 'ALL' }, securities).map((k) => k.id)).toEqual([b.id]);
    expect(filterOpenTasks(all, { search: 'טב', account: 'ALL' }, securities).map((k) => k.id)).toEqual([b.id]);
  });

  it('keeps the task just saved visible', () => {
    expect(filterOpenTasks(all, defaultOpenTaskFilters(1), securities, c.id).map((k) => k.id)).toEqual([c.id, a.id]);
  });
});

describe('dueState', () => {
  it('marks overdue, today and later', () => {
    expect(dueState({ status: 'OPEN', dueDate: '2026-12-02' }, today)).toBe('overdue');
    expect(dueState({ status: 'OPEN', dueDate: today }, today)).toBe('today');
    expect(dueState({ status: 'OPEN', dueDate: '2026-12-04' }, today)).toBe('later');
  });
});

describe('closedDate', () => {
  it('is the Jerusalem date of the completion time', () => {
    // 23:30 UTC on Dec 2 is already Dec 3 in Israel (UTC+2).
    expect(closedDate({ doneAt: '2026-12-02T23:30:00.000Z' })).toBe('2026-12-03');
    expect(closedDate({ doneAt: null })).toBeNull();
  });
});

describe('filterClosedTasks', () => {
  const d1 = task({ status: 'DONE', doneAt: '2026-11-20T09:00:00.000Z', doneNote: 'sold half', description: 'Review stop loss' });
  const d2 = task({ status: 'DONE', doneAt: '2026-12-02T09:00:00.000Z', doneNote: 'ok', securityId: 2, description: 'Call broker' });
  const old = task({ status: 'DONE', doneAt: '2026-09-01T09:00:00.000Z', doneNote: 'ok' });
  const cancelled = task({ status: 'CANCELLED', dueDate: '2026-11-01' });
  const open = task({});
  const all = [d1, d2, old, cancelled, open];

  it('shows done and cancelled tasks, newest completion first, cancelled without a time last', () => {
    expect(filterClosedTasks(all, defaultClosedTaskFilters(today), securities).map((k) => k.id)).toEqual([d2.id, d1.id, cancelled.id]);
  });

  it('"all dates" includes older completions', () => {
    const f = { ...defaultClosedTaskFilters(today), range: { from: null, to: null } };
    expect(filterClosedTasks(all, f, securities).map((k) => k.id)).toEqual([d2.id, d1.id, old.id, cancelled.id]);
  });

  it('filters by security and by partial description text', () => {
    const base = { ...defaultClosedTaskFilters(today), range: { from: null, to: null } };
    expect(filterClosedTasks(all, { ...base, search: 'TEVA' }, securities).map((k) => k.id)).toEqual([d2.id]);
    expect(filterClosedTasks(all, { ...base, description: 'stop' }, securities).map((k) => k.id)).toEqual([d1.id]);
  });
});

describe('parseTaskPrefill', () => {
  it('reads security and account ids', () => {
    expect(parseTaskPrefill(new URLSearchParams('security=4&account=2'))).toEqual({ securityId: 4, accountId: 2 });
    expect(parseTaskPrefill(new URLSearchParams('security=abc'))).toEqual({ securityId: null, accountId: null });
  });
});
