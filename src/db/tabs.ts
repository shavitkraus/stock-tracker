// Multi-tab access (owner decision 2026-12-07, SPEC_ADDENDUM; supersedes the single-tab guard of
// spec §3.4). opfs-sahpool allows one connection per origin, so one tab — the leader, holder of
// the Web Lock DB_LOCK — opens the database worker and serves every tab's requests over a
// BroadcastChannel. The other tabs are followers. When the leader goes away its lock passes to a
// follower, which opens the database itself and takes over.
//
// Every tab has ONE DbClient for its whole life; its transport sends to the current leader (or,
// in the leader, straight to the local host). Each client operation holds the cross-tab lock
// DB_OP_LOCK, so transactions from different tabs never interleave.
//
// The browser primitives (channels, locks) are injected so this runs under Node tests with fakes.
import { createDbClient, DB_OP_LOCK, type DbClient, type DbTransport, type RequestBody, type WriteKind } from './client';
import {
  DbError,
  type ConsoleInspection,
  type ConsoleResult,
  type DbInfo,
  type DbRequest,
  type DbResponse,
  type RestoreCommitResult,
  type RestorePreview,
  type Row,
  type SnapshotInfo,
} from './protocol';

export const DB_LOCK = 'stock-tracker-db';
export const RPC_CHANNEL = 'stock-tracker-db-rpc';
export const EVENTS_CHANNEL = 'stock-tracker-events';
/** Held by the leader for its lifetime; a follower that obtains it knows the leader is gone. */
export const leaderLockName = (sessionId: string) => `stock-tracker-leader-${sessionId}`;
/**
 * A request the leader has not acknowledged after this long fails (e.g. the leader tab is frozen).
 * Once acknowledged it waits for its reply without a limit: a slow export or restore must not
 * fail, and a leader that dies is noticed through its lock (instance.leaderChanged).
 */
export const NO_REPLY_MS = 15_000;

/** The part of BroadcastChannel used here. */
export interface ChannelLike {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
  close(): void;
}

/** Like navigator.locks.request(name, fn): waits for the lock, holds it while `fn` runs. */
export type LockRequest = <T>(name: string, fn: () => Promise<T>) => Promise<T>;

export type TabRole = 'leader' | 'follower';

type RpcMessage =
  | { type: 'who-is-leader'; from: string }
  | { type: 'leader-ready'; from: string }
  | { type: 'request'; from: string; to: string; req: DbRequest }
  /** Sent by the leader as soon as it receives a request, before running it. */
  | { type: 'ack'; from: string; to: string; id: number }
  | { type: 'response'; from: string; to: string; res: DbResponse };

export interface ChangedMessage {
  type: 'changed';
  from: string;
  kind: WriteKind;
}

const BEGIN_SQL = /^\s*BEGIN\b/i;
const END_SQL = /^\s*(COMMIT|END|ROLLBACK)\b/i;
const ROLLBACK_SQL = /^\s*ROLLBACK\b/i;

const leaderChanged = () =>
  new DbError('instance.leaderChanged', 'The tab that held the database closed during the operation; it was not saved');
const noReply = () => new DbError('instance.noReply', 'The tab that holds the database did not reply');

// ---------------------------------------------------------------- host (leader side)

/** Serves requests from every session (tab) against the leader's local transport. */
export interface DbHost {
  serve(from: string, req: DbRequest): Promise<unknown>;
}

/**
 * Runs requests on the local transport and remembers which session has a transaction open. A
 * request from another session while it is open means its owner died mid-transaction (the
 * cross-tab op lock was released with it): that transaction is rolled back first. A new BEGIN
 * from the owner itself also means its previous transaction was abandoned.
 */
export function createDbHost(transport: DbTransport): DbHost {
  let txOwner: string | null = null;
  return {
    async serve(from, req) {
      const sql = req.op === 'exec' ? req.sql : '';
      if (txOwner !== null && (txOwner !== from || BEGIN_SQL.test(sql))) {
        txOwner = null;
        await transport.exec('ROLLBACK').catch(() => undefined);
      }
      if (ROLLBACK_SQL.test(sql)) txOwner = null;
      const result = await dispatch(transport, req);
      if (BEGIN_SQL.test(sql)) txOwner = from;
      else if (END_SQL.test(sql)) txOwner = null;
      return result;
    },
  };
}

function dispatch(t: DbTransport, req: DbRequest): Promise<unknown> {
  switch (req.op) {
    case 'exec':
      return t.exec(req.sql, req.params);
    case 'info':
      return t.info();
    case 'exportClean':
      return t.exportClean(req.settings);
    case 'vacuum':
      return t.vacuum();
    case 'snapshot':
      return t.snapshot(req.reason);
    case 'dropSnapshot':
      return t.dropSnapshot(req.name);
    case 'listSnapshots':
      return t.listSnapshots();
    case 'consoleInspect':
      return t.consoleInspect(req.sql, req.mode);
    case 'console':
      return t.console(req.req);
    case 'restorePreview':
      return t.restorePreview(req.source);
    case 'restoreCommit':
      return t.restoreCommit(req.token);
    case 'restoreCancel':
      return t.restoreCancel(req.token);
    case 'open':
    case 'close':
      // The leader's connection is opened and closed by the leader alone.
      return Promise.reject(new Error(`Operation ${req.op} is not served to other tabs`));
  }
}

// ---------------------------------------------------------------- tab

export interface TabDeps {
  /** Random per tab by default. */
  sessionId?: string;
  channel(name: string): ChannelLike;
  lock: LockRequest;
  /** Opens the database; called once when this tab becomes the leader. */
  open(): Promise<DbTransport>;
  noReplyMs?: number;
}

export interface TabCallbacks {
  /** This tab became the leader (it starts as a follower). */
  onRole?(role: TabRole): void;
  /** Another tab wrote to the database. */
  onRemoteWrite?(kind: WriteKind): void;
  /** Opening the database failed after this tab was elected; another tab may try. */
  onError?(err: unknown): void;
}

export interface Tab {
  readonly sessionId: string;
  /** The tab's client for its whole life; it follows the leader. */
  readonly client: DbClient;
  role(): TabRole;
  /** Stops taking part (tests; a real tab just closes): channels closed, locks released. */
  close(): void;
}

function randomId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2);
}

export function startTab(deps: TabDeps, callbacks: TabCallbacks = {}): Tab {
  const self = deps.sessionId ?? randomId();
  const noReplyMs = deps.noReplyMs ?? NO_REPLY_MS;
  const rpc = deps.channel(RPC_CHANNEL);
  const events = deps.channel(EVENTS_CHANNEL);

  let role: TabRole = 'follower';
  let closed = false;
  let leaderId: string | null = null;
  let host: DbHost | null = null;
  let local: DbTransport | null = null;
  /** The leader a transaction of this tab was begun on (it does not survive a leader change). */
  let txLeader: string | null = null;
  let waiters: (() => void)[] = [];
  const heldLocks: (() => void)[] = [];
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  let nextId = 1;

  const post = (message: RpcMessage) => {
    if (!closed) rpc.postMessage(message);
  };

  function setLeader(id: string | null): void {
    leaderId = id;
    if (id === null) return;
    const w = waiters;
    waiters = [];
    for (const wake of w) wake();
  }

  async function whenLeader(): Promise<string> {
    while (leaderId === null) await new Promise<void>((wake) => waiters.push(wake));
    return leaderId;
  }

  function rejectInFlight(): void {
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(leaderChanged());
    }
    pending.clear();
  }

  /** Holds `name` until this tab closes; resolves once it is held. */
  function holdLock(name: string): Promise<void> {
    return new Promise<void>((acquired, failed) => {
      deps
        .lock(
          name,
          () =>
            new Promise<void>((release) => {
              heldLocks.push(release);
              if (closed) release();
              acquired();
            }),
        )
        .catch(failed);
    });
  }

  function followLeader(id: string): void {
    if (role === 'leader' || leaderId === id) return;
    // Anything sent to a previous leader cannot be answered by this one.
    if (leaderId !== null) rejectInFlight();
    setLeader(id);
    // Granted only once the leader's tab is gone.
    void deps
      .lock(leaderLockName(id), async () => undefined)
      .then(() => {
        if (closed || leaderId !== id) return;
        setLeader(null);
        rejectInFlight();
        post({ type: 'who-is-leader', from: self });
      })
      .catch(() => undefined);
  }

  async function becomeLeader(releaseDbLock: () => void): Promise<void> {
    await holdLock(leaderLockName(self));
    try {
      local = await deps.open();
    } catch (err) {
      releaseDbLock();
      callbacks.onError?.(err);
      return;
    }
    if (closed) return;
    host = createDbHost(local);
    role = 'leader';
    rejectInFlight();
    setLeader(self);
    post({ type: 'leader-ready', from: self });
    callbacks.onRole?.('leader');
  }

  async function serveRemote(from: string, req: DbRequest): Promise<void> {
    post({ type: 'ack', from: self, to: from, id: req.id });
    let res: DbResponse;
    try {
      res = { id: req.id, ok: true, result: await host!.serve(from, req) };
    } catch (err) {
      res = {
        id: req.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        ...(err instanceof DbError ? { code: err.code } : {}),
      };
    }
    post({ type: 'response', from: self, to: from, res });
  }

  /** The leader has the request: from now on only its reply or its death ends the wait. */
  function acknowledge(id: number): void {
    const p = pending.get(id);
    if (p) clearTimeout(p.timer);
  }

  function settle(res: DbResponse): void {
    const p = pending.get(res.id);
    if (!p) return;
    pending.delete(res.id);
    clearTimeout(p.timer);
    if (res.ok) p.resolve(res.result);
    else p.reject(res.code ? new DbError(res.code, res.error) : new Error(res.error));
  }

  function send(to: string, req: DbRequest): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(req.id);
        reject(noReply());
      }, noReplyMs);
      pending.set(req.id, { resolve, reject, timer });
      post({ type: 'request', from: self, to, req });
    });
  }

  async function call<T>(body: RequestBody): Promise<T> {
    const sql = body.op === 'exec' ? body.sql : '';
    const leader = await whenLeader();
    if (txLeader !== null && txLeader !== leader) {
      // The transaction lived in a tab that has gone, and went with it.
      if (ROLLBACK_SQL.test(sql)) {
        txLeader = null;
        return [] as T;
      }
      throw leaderChanged();
    }
    const req = { ...body, id: nextId++ } as DbRequest;
    const result = leader === self ? await host!.serve(self, req) : await send(leader, req);
    if (BEGIN_SQL.test(sql)) txLeader = leader;
    else if (END_SQL.test(sql)) txLeader = null;
    return result as T;
  }

  rpc.onmessage = (event: MessageEvent) => {
    const msg = event.data as RpcMessage;
    if (closed || msg.from === self) return;
    switch (msg.type) {
      case 'who-is-leader':
        if (role === 'leader') post({ type: 'leader-ready', from: self });
        break;
      case 'leader-ready':
        followLeader(msg.from);
        break;
      case 'request':
        if (role === 'leader' && msg.to === self) void serveRemote(msg.from, msg.req);
        break;
      case 'ack':
        if (msg.to === self) acknowledge(msg.id);
        break;
      case 'response':
        if (msg.to === self) settle(msg.res);
        break;
    }
  };

  events.onmessage = (event: MessageEvent) => {
    const msg = event.data as ChangedMessage;
    if (closed || msg.type !== 'changed' || msg.from === self) return;
    callbacks.onRemoteWrite?.(msg.kind);
  };

  const transport: DbTransport = {
    exec: (sql, params) => call<Row[]>({ op: 'exec', sql, params }),
    info: () => call<DbInfo>({ op: 'info' }),
    exportClean: (settings) => call<Uint8Array>({ op: 'exportClean', settings }),
    vacuum: () => call<void>({ op: 'vacuum' }),
    snapshot: (reason) => call<SnapshotInfo | null>({ op: 'snapshot', reason }),
    dropSnapshot: (name) => call<void>({ op: 'dropSnapshot', name }),
    listSnapshots: () => call<SnapshotInfo[]>({ op: 'listSnapshots' }),
    consoleInspect: (sql, mode) => call<ConsoleInspection>({ op: 'consoleInspect', sql, mode }),
    console: (req) => call<ConsoleResult>({ op: 'console', req }),
    restorePreview: (source) => call<RestorePreview>({ op: 'restorePreview', source }),
    restoreCommit: (token) => call<RestoreCommitResult>({ op: 'restoreCommit', token }),
    restoreCancel: (token) => call<void>({ op: 'restoreCancel', token }),
    // Only the leader's own connection can be closed, and only by the leader.
    close: async () => {
      if (role === 'leader') await local?.close();
    },
  };

  const client = createDbClient(transport, {
    withLock: (fn) => deps.lock(DB_OP_LOCK, fn),
    onWrite: (kind) => {
      if (!closed) events.postMessage({ type: 'changed', from: self, kind } satisfies ChangedMessage);
    },
  });

  // Election: wait for the database lock; whoever holds it is the leader until its tab closes.
  void deps
    .lock(
      DB_LOCK,
      () =>
        new Promise<void>((release) => {
          heldLocks.push(release);
          if (closed) return release();
          void becomeLeader(release);
        }),
    )
    .catch((err: unknown) => callbacks.onError?.(err));
  post({ type: 'who-is-leader', from: self });

  return {
    sessionId: self,
    client,
    role: () => role,
    close() {
      if (closed) return;
      closed = true;
      rpc.onmessage = null;
      events.onmessage = null;
      rpc.close();
      events.close();
      for (const p of pending.values()) clearTimeout(p.timer);
      pending.clear();
      for (const release of heldLocks.splice(0)) release();
    },
  };
}
