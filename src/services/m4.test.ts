// Watchlist and task services against in-memory SQLite (spec §9.6, §9.7).
import { beforeEach, describe, expect, it } from 'vitest';
import type { DbClient } from '../db/client';
import { openMemoryDb } from '../db/testing/memoryDb';
import { createAccount, deleteAccount } from './accounts';
import { loadAppData } from './appData';
import { ValidationError, type ServiceEnv } from './core';
import { createSecurity, deleteSecurity, SecurityInUseError, setManualPrice } from './securities';
import { completeTask, createTask, deleteTask, reopenTask, updateTask } from './tasks';
import { createWatchItem, deleteWatchItem, updateWatchItem } from './watchlist';

let db: DbClient;
let env: ServiceEnv;

beforeEach(async () => {
  db = await openMemoryDb();
  env = { db, clock: () => new Date('2026-12-03T10:00:00Z') };
});

async function setup() {
  const acc = await createAccount(env, { name: 'Main' });
  const sec = await createSecurity(env, { name: 'Nvidia', ticker: 'NVDA', exchange: 'NASDAQ', currency: 'USD', securityType: 'STOCK' });
  await setManualPrice(env, sec, 100);
  return { acc, sec };
}

describe('watchlist', () => {
  it('adds an item that persists and appears in the read model (§9.6)', async () => {
    const { sec } = await setup();
    const id = await createWatchItem(env, { securityId: sec, addedDate: '2026-12-03', alertPrice: 120, notes: ' breakout ' });
    const data = await loadAppData(env);
    expect(data.watchlist).toEqual([
      { id, securityId: sec, addedDate: '2026-12-03', alertPrice: 120, alertDirection: 'ABOVE', notes: 'breakout' },
    ]);
  });

  it('defaults the direction to BELOW under the current price and keeps an explicit one', async () => {
    const { sec } = await setup();
    const below = await createWatchItem(env, { securityId: sec, addedDate: '2026-12-03', alertPrice: 80 });
    const explicit = await createWatchItem(env, { securityId: sec, addedDate: '2026-12-03', alertPrice: 80, alertDirection: 'ABOVE' });
    const none = await createWatchItem(env, { securityId: sec, addedDate: '2026-12-03' });
    const dir = async (id: number) => (await db.exec('SELECT alert_direction AS d FROM watchlist WHERE id = ?', [id]))[0]!.d;
    expect(await dir(below)).toBe('BELOW');
    expect(await dir(explicit)).toBe('ABOVE');
    expect(await dir(none)).toBeNull();
  });

  it('edits and deletes, and refuses bad input', async () => {
    const { sec } = await setup();
    const id = await createWatchItem(env, { securityId: sec, addedDate: '2026-12-03', alertPrice: 120 });
    await updateWatchItem(env, id, { securityId: sec, addedDate: '2026-12-01', alertPrice: 90, alertDirection: 'BELOW', notes: 'n' });
    expect((await loadAppData(env)).watchlist[0]).toMatchObject({ addedDate: '2026-12-01', alertPrice: 90, alertDirection: 'BELOW' });
    await expect(createWatchItem(env, { securityId: sec, addedDate: '2026-02-30' })).rejects.toBeInstanceOf(ValidationError);
    await expect(createWatchItem(env, { securityId: sec, addedDate: '2026-12-03', alertPrice: -1 })).rejects.toBeInstanceOf(ValidationError);
    await expect(createWatchItem(env, { securityId: 999, addedDate: '2026-12-03' })).rejects.toBeInstanceOf(ValidationError);
    await deleteWatchItem(env, id);
    expect((await loadAppData(env)).watchlist).toEqual([]);
  });

  it('keeps a watched security from being deleted', async () => {
    const { sec } = await setup();
    await createWatchItem(env, { securityId: sec, addedDate: '2026-12-03' });
    await expect(deleteSecurity(env, sec)).rejects.toBeInstanceOf(SecurityInUseError);
  });
});

describe('tasks', () => {
  it('creates, edits, completes with a note, reopens and deletes (§9.7)', async () => {
    const { acc, sec } = await setup();
    const id = await createTask(env, { securityId: sec, accountId: acc, dueDate: '2026-12-10', description: 'Check earnings' });
    await updateTask(env, id, { securityId: sec, accountId: null, dueDate: '2026-12-12', description: 'Check earnings call' });
    let t = (await loadAppData(env)).tasks[0]!;
    expect(t).toMatchObject({ accountId: null, dueDate: '2026-12-12', description: 'Check earnings call', status: 'OPEN' });

    await completeTask(env, id);
    expect((await loadAppData(env)).tasks[0]).toMatchObject({ status: 'DONE', doneNote: null, doneAt: '2026-12-03T10:00:00.000Z' });
    await reopenTask(env, id);
    await completeTask(env, id, 'Listened, holding');
    t = (await loadAppData(env)).tasks[0]!;
    expect(t).toMatchObject({ status: 'DONE', doneNote: 'Listened, holding', doneAt: '2026-12-03T10:00:00.000Z' });
    await expect(completeTask(env, id, 'again')).rejects.toBeInstanceOf(ValidationError);

    await reopenTask(env, id);
    expect((await loadAppData(env)).tasks[0]).toMatchObject({ status: 'OPEN', doneAt: null, doneNote: null });
    await deleteTask(env, id);
    expect((await loadAppData(env)).tasks).toEqual([]);
  });

  it('refuses a missing description, account or security', async () => {
    const { sec } = await setup();
    await expect(createTask(env, { securityId: sec, dueDate: '2026-12-10', description: '' })).rejects.toBeInstanceOf(ValidationError);
    await expect(createTask(env, { securityId: sec, accountId: 999, dueDate: '2026-12-10', description: 'x' })).rejects.toBeInstanceOf(ValidationError);
    await expect(createTask(env, { securityId: 999, dueDate: '2026-12-10', description: 'x' })).rejects.toBeInstanceOf(ValidationError);
  });

  it("goes with its account when the account is deleted", async () => {
    const { acc, sec } = await setup();
    await createTask(env, { securityId: sec, accountId: acc, dueDate: '2026-12-10', description: 'x' });
    await createTask(env, { securityId: sec, dueDate: '2026-12-10', description: 'no account' });
    await deleteAccount(env, acc);
    expect((await loadAppData(env)).tasks.map((t) => t.description)).toEqual(['no account']);
  });
});
