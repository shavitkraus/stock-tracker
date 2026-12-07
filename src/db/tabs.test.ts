// Multi-tab access (tabs.ts) with in-memory fakes of BroadcastChannel and Web Locks. Every tab's
// "worker" is the same memory database, as every real tab opens the same OPFS file.
import { describe, expect, it, vi } from 'vitest';
import type { DbTransport } from './client';
import { DbError } from './protocol';
import { DB_LOCK, leaderLockName, RPC_CHANNEL, startTab, type ChannelLike, type LockRequest, type Tab, type TabCallbacks } from './tabs';
import { openMemoryDb } from './testing/memoryDb';

/** BroadcastChannel: delivered asynchronously, structured-cloned, never to the sender itself. */
function createBus(): (name: string) => ChannelLike {
  const channels = new Map<string, Set<ChannelLike>>();
  return (name) => {
    const members = channels.get(name) ?? new Set<ChannelLike>();
    channels.set(name, members);
    const channel: ChannelLike = {
      onmessage: null,
      postMessage(message) {
        const data = structuredClone(message);
        for (const other of members) {
          if (other !== channel) setTimeout(() => other.onmessage?.({ data } as MessageEvent), 0);
        }
      },
      close() {
        members.delete(channel);
      },
    };
    members.add(channel);
    return channel;
  };
}

/** Web Locks: FIFO per name; `kill` releases everything a tab held, as the browser does when it closes. */
class FakeLocks {
  private holders = new Map<string, { owner: string; done: () => void }>();
  private queues = new Map<string, { owner: string; grant: () => void }[]>();

  forOwner(owner: string): LockRequest {
    return <T>(name: string, fn: () => Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        const grant = () => {
          let released = false;
          const done = () => {
            if (released) return;
            released = true;
            this.holders.delete(name);
            this.queues.get(name)?.shift()?.grant();
          };
          this.holders.set(name, { owner, done });
          Promise.resolve().then(fn).then(resolve, reject).finally(done);
        };
        if (this.holders.has(name)) {
          const q = this.queues.get(name) ?? [];
          this.queues.set(name, q);
          q.push({ owner, grant });
        } else {
          grant();
        }
      });
  }

  kill(owner: string): void {
    for (const [name, q] of this.queues) this.queues.set(name, q.filter((e) => e.owner !== owner));
    for (const h of [...this.holders.values()]) if (h.owner === owner) h.done();
  }
}

async function waitFor(check: () => boolean, ms = 2000): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

async function setup(wrap: (db: DbTransport) => DbTransport = (db) => db) {
  const db: DbTransport = await openMemoryDb();
  await db.exec('CREATE TABLE t (x INTEGER)');
  const transport = wrap(db);
  const bus = createBus();
  const locks = new FakeLocks();
  // A newly opened connection has no transaction open (a dead leader's one died with its worker).
  const open = vi.fn(async () => {
    await db.exec('ROLLBACK').catch(() => undefined);
    return transport;
  });
  const tab = (id: string, callbacks?: TabCallbacks): Tab =>
    startTab({ sessionId: id, channel: bus, lock: locks.forOwner(id), open, noReplyMs: 300 }, callbacks);
  const kill = (t: Tab) => {
    locks.kill(t.sessionId);
    t.close();
  };
  const values = async (t: Tab) => (await t.client.exec<{ x: number }>('SELECT x FROM t ORDER BY x')).map((r) => r.x);
  return { db, tab, kill, open, values, bus, locks };
}

describe('tabs', () => {
  it('a follower reads and writes through the leader', async () => {
    const { tab, open, values } = await setup();
    const a = tab('A');
    await waitFor(() => a.role() === 'leader');
    const b = tab('B');
    await b.client.transaction(async (tx) => {
      await tx.exec('INSERT INTO t VALUES (1)');
      await tx.exec('INSERT INTO t VALUES (?)', [2]);
    });
    await b.client.exec('INSERT INTO t VALUES (3)');
    expect(await values(a)).toEqual([1, 2, 3]);
    expect(await values(b)).toEqual([1, 2, 3]);
    expect(b.role()).toBe('follower');
    expect(open).toHaveBeenCalledTimes(1);
    expect((await b.client.info()).fileName).toBe(':memory:');
  });

  it('keeps DbError codes across tabs', async () => {
    const { tab } = await setup();
    const a = tab('A');
    await waitFor(() => a.role() === 'leader');
    const b = tab('B');
    const err = await b.client.restoreCommit('no-such-token').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DbError);
    expect((err as DbError).code).toBe('restore.unknown_token');
  });

  it('a failed transaction in a follower is rolled back', async () => {
    const { tab, values } = await setup();
    const a = tab('A');
    await waitFor(() => a.role() === 'leader');
    const b = tab('B');
    await expect(
      b.client.transaction(async (tx) => {
        await tx.exec('INSERT INTO t VALUES (1)');
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await values(a)).toEqual([]);
  });

  it('does not interleave transactions from two tabs', async () => {
    const { tab, values } = await setup();
    const a = tab('A');
    await waitFor(() => a.role() === 'leader');
    const b = tab('B');
    const bump = (t: Tab) =>
      t.client.transaction(async (tx) => {
        const [row] = await tx.exec<{ n: number }>('SELECT count(*) AS n FROM t');
        await new Promise((r) => setTimeout(r, 20));
        await tx.exec('INSERT INTO t VALUES (?)', [Number(row!.n) + 1]);
      });
    await Promise.all([bump(a), bump(b), bump(a), bump(b)]);
    expect(await values(a)).toEqual([1, 2, 3, 4]);
  });

  it('when the leader dies, in-flight requests fail with instance.leaderChanged and a follower takes over', async () => {
    const gate = deferred();
    const { tab, kill, open, values } = await setup((db) => ({
      ...db,
      exec: async (sql, params) => {
        if (sql === 'SELECT 42') await gate.promise;
        return db.exec(sql, params);
      },
    }));
    const roles: string[] = [];
    const a = tab('A');
    await waitFor(() => a.role() === 'leader');
    const b = tab('B', { onRole: (r) => roles.push(r) });
    const c = tab('C');
    await c.client.exec('INSERT INTO t VALUES (1)');

    const stuck = b.client.exec('SELECT 42').catch((e: unknown) => e);
    await new Promise((r) => setTimeout(r, 20));
    kill(a);
    const err = await stuck;
    expect(err).toBeInstanceOf(DbError);
    expect((err as DbError).code).toBe('instance.leaderChanged');

    await waitFor(() => b.role() === 'leader');
    expect(roles).toEqual(['leader']);
    expect(open).toHaveBeenCalledTimes(2);
    await c.client.exec('INSERT INTO t VALUES (2)');
    expect(await values(c)).toEqual([1, 2]);
    expect(await values(b)).toEqual([1, 2]);
    gate.resolve();
  });

  it('a transaction begun on a leader that died fails instead of continuing on the next one', async () => {
    const { tab, kill, values } = await setup();
    const a = tab('A');
    await waitFor(() => a.role() === 'leader');
    const b = tab('B');
    const c = tab('C');
    const inserted = deferred();
    const proceed = deferred();
    const tx = b.client
      .transaction(async (runner) => {
        await runner.exec('INSERT INTO t VALUES (1)');
        inserted.resolve();
        await proceed.promise;
        await runner.exec('INSERT INTO t VALUES (2)');
      })
      .catch((e: unknown) => e);
    await inserted.promise;
    kill(a);
    await waitFor(() => b.role() === 'leader' || c.role() === 'leader');
    proceed.resolve();
    const err = await tx;
    expect((err as DbError).code).toBe('instance.leaderChanged');
    expect(await values(c)).toEqual([]);
  });

  it('rolls back a transaction left open by a follower that died', async () => {
    const { tab, kill, values } = await setup();
    const a = tab('A');
    await waitFor(() => a.role() === 'leader');
    const b = tab('B');
    const inserted = deferred();
    void b.client.transaction(async (tx) => {
      await tx.exec('INSERT INTO t VALUES (7)');
      inserted.resolve();
      await new Promise(() => undefined);
    });
    await inserted.promise;
    kill(b);
    expect(await values(a)).toEqual([]);
    await a.client.transaction(async (tx) => {
      await tx.exec('INSERT INTO t VALUES (8)');
    });
    expect(await values(a)).toEqual([8]);
  });

  it('a request the leader does not acknowledge fails with instance.noReply', async () => {
    const { tab, bus, locks } = await setup();
    // A frozen leader: it holds the locks and announced itself, but never handles a message.
    const frozen = locks.forOwner('Z');
    void frozen(DB_LOCK, () => new Promise(() => undefined));
    void frozen(leaderLockName('Z'), () => new Promise(() => undefined));
    const b = tab('B');
    bus(RPC_CHANNEL).postMessage({ type: 'leader-ready', from: 'Z' });
    const err = await b.client.exec('SELECT 1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DbError);
    expect((err as DbError).code).toBe('instance.noReply');
  });

  it('an acknowledged request may take longer than the reply timeout', async () => {
    const { tab } = await setup((db) => ({
      ...db,
      exec: async (sql, params) => {
        // Twice the test's noReplyMs (300 ms): a slow export or restore.
        if (sql === 'SELECT 42 AS n') await new Promise((r) => setTimeout(r, 600));
        return db.exec(sql, params);
      },
    }));
    const a = tab('A');
    await waitFor(() => a.role() === 'leader');
    const b = tab('B');
    expect(await b.client.exec('SELECT 42 AS n')).toEqual([{ n: 42 }]);
  });

  it('tells the other tabs after a write, not after a read', async () => {
    const { tab } = await setup();
    const seenA = vi.fn();
    const seenB = vi.fn();
    const a = tab('A', { onRemoteWrite: seenA });
    await waitFor(() => a.role() === 'leader');
    const b = tab('B', { onRemoteWrite: seenB });

    await b.client.transaction(async (tx) => {
      await tx.exec('INSERT INTO t VALUES (1)');
    });
    await waitFor(() => seenA.mock.calls.length === 1);
    expect(seenA).toHaveBeenCalledWith('data');

    await a.client.exec('INSERT INTO t VALUES (2)');
    await waitFor(() => seenB.mock.calls.length === 1);

    await a.client.exec('SELECT * FROM t');
    await b.client.exec('SELECT * FROM t');
    // Reads in a transaction (like loadAppData), WITH queries and writes that change no row are
    // not announced: announcing them made two tabs refresh each other endlessly.
    await b.client.transaction((tx) => tx.exec('SELECT * FROM t'));
    await a.client.transaction((tx) => tx.exec('SELECT * FROM t'));
    await b.client.exec('WITH r AS (SELECT x FROM t) SELECT * FROM r');
    await b.client.exec('UPDATE t SET x = 0 WHERE x > 100');
    await new Promise((r) => setTimeout(r, 20));
    expect(seenA).toHaveBeenCalledTimes(1);
    expect(seenB).toHaveBeenCalledTimes(1);
  });
});
