// Built-in strategy catalogue: once the app data is ready, make sure every catalogue entry has a
// row in option_strategies (syncStrategyCatalog). Writes only when something is missing, and
// refreshes the screens when it did.
import { useEffect } from 'react';
import type { ServiceEnv } from '../../services/core';
import { syncStrategyCatalog } from '../../services/options';
import { queryClient } from './env';
import { useIsLeader } from './instanceRole';
import { EXPIRY_CHECK_MS } from './optionExpiry';

export interface CatalogSyncRunner {
  /** Syncs once; a call during a run joins it, later calls do nothing. A failed run is retried on the next call. */
  run(): Promise<void>;
}

export function createCatalogSyncRunner(
  sync: () => Promise<number>,
  onChanged: () => void | Promise<void>,
  onError: (err: unknown) => void = () => {},
): CatalogSyncRunner {
  let running: Promise<void> | null = null;
  let done = false;
  return {
    run() {
      if (running) return running;
      if (done) return Promise.resolve();
      running = (async () => {
        try {
          const changed = await sync();
          done = true;
          if (changed > 0) await onChanged();
        } catch (err) {
          onError(err);
        } finally {
          running = null;
        }
      })();
      return running;
    },
  };
}

// One runner per database connection (a remount or StrictMode's double effect joins it).
const runners = new WeakMap<ServiceEnv, CatalogSyncRunner>();

/**
 * Runs the catalogue sync once per database connection, once `ready` (the app data loaded). After
 * a failure it is retried every minute and when the tab becomes visible, like the option expiry
 * (a call after a successful run does nothing). Leader tab only.
 */
export function useStrategyCatalogSync(env: ServiceEnv, ready: boolean): void {
  const leader = useIsLeader();
  useEffect(() => {
    if (!ready || !leader) return;
    let r = runners.get(env);
    if (!r) {
      r = createCatalogSyncRunner(
        async () => (await syncStrategyCatalog(env)).changed,
        () => queryClient.invalidateQueries(),
        (err) => console.warn('Strategy catalogue sync failed', err),
      );
      runners.set(env, r);
    }
    const runner = r;
    const tick = () => void runner.run();
    tick();
    const id = setInterval(tick, EXPIRY_CHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [env, ready, leader]);
}
