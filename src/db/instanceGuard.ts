// Single-instance guard (spec §3.4). opfs-sahpool allows one connection, so only the tab
// holding the Web Lock may open the database. A second tab can ask the holder to let go.

const LOCK_NAME = 'stock-tracker-db';
const CHANNEL_NAME = 'stock-tracker-instance';

export interface InstanceHandle {
  /** Give the lock up (after the database connection has been closed). */
  release(): void;
}

/**
 * Tries to become the active instance without waiting.
 * `onTakeoverRequested` is called when another tab pressed "Use here"; it must close
 * the database and then call `release()` on the handle.
 */
export function tryAcquireInstance(
  onTakeoverRequested: () => void,
): Promise<InstanceHandle | null> {
  return acquire({ ifAvailable: true }, onTakeoverRequested);
}

/** Asks the current holder to close, then waits until the lock is ours. */
export function takeOverInstance(onTakeoverRequested: () => void): Promise<InstanceHandle> {
  const channel = new BroadcastChannel(CHANNEL_NAME);
  channel.postMessage({ type: 'takeover' });
  channel.close();
  return acquire({}, onTakeoverRequested) as Promise<InstanceHandle>;
}

function acquire(
  options: LockOptions,
  onTakeoverRequested: () => void,
): Promise<InstanceHandle | null> {
  return new Promise((resolveAcquired, rejectAcquired) => {
    navigator.locks
      .request(LOCK_NAME, options, (lock) => {
        if (!lock) {
          resolveAcquired(null);
          return undefined;
        }
        const channel = new BroadcastChannel(CHANNEL_NAME);
        channel.onmessage = (event: MessageEvent<{ type: string }>) => {
          if (event.data.type === 'takeover') onTakeoverRequested();
        };
        // The lock is held for as long as this promise stays pending.
        return new Promise<void>((releaseLock) => {
          resolveAcquired({
            release: () => {
              channel.close();
              releaseLock();
            },
          });
        });
      })
      .catch(rejectAcquired);
  });
}
