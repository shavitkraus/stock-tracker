// Automatic option expiry (SPEC_ADDENDUM §D.2): open options whose expiry date has passed are
// closed at price 0. Runs once the app data is ready, then again whenever the day changes while
// the app is open (checked every minute and when the tab becomes visible).
import { useEffect } from 'react';
import { create } from 'zustand';
import { nowInJerusalem } from '../../domain/dates';
import type { ServiceEnv } from '../../services/core';
import { expireOptions } from '../../services/options';
import { queryClient } from './env';
import { useIsLeader } from './instanceRole';

export const EXPIRY_CHECK_MS = 60_000;

export interface ExpiryRunner {
  /**
   * Expires what is due on `today`. Runs at most once per day: a call while a run is in progress
   * joins that run, and a later call on the same day does nothing. A failed run is retried on the
   * next call.
   */
  check(today: string): Promise<void>;
}

export function createExpiryRunner(
  expire: (today: string) => Promise<number[]>,
  onExpired: (ids: number[]) => void | Promise<void>,
  onError: (err: unknown) => void = () => {},
  onOk: () => void = () => {},
): ExpiryRunner {
  let running: Promise<void> | null = null;
  let doneFor: string | null = null;
  return {
    check(today) {
      if (running) return running;
      if (doneFor === today) return Promise.resolve();
      running = (async () => {
        try {
          const ids = await expire(today);
          doneFor = today;
          onOk();
          if (ids.length > 0) await onExpired(ids);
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

/** Whether the last expiry run failed; the Options screen shows a warning while it is set. */
export const useExpiryStatus = create<{ failed: boolean }>(() => ({ failed: false }));

// One runner per database connection, so a remount (or StrictMode's double effect) cannot start a
// second run.
const runners = new WeakMap<ServiceEnv, ExpiryRunner>();

function runnerFor(env: ServiceEnv): ExpiryRunner {
  let r = runners.get(env);
  if (!r) {
    r = createExpiryRunner(
      (today) => expireOptions(env, today),
      // Every screen reads the shared snapshot: refresh it so cash and the option lists update.
      () => queryClient.invalidateQueries(),
      (err) => {
        console.warn('Option expiry failed', err);
        useExpiryStatus.setState({ failed: true });
      },
      () => useExpiryStatus.setState({ failed: false }),
    );
    runners.set(env, r);
  }
  return r;
}

/** Starts the expiry check for the lifetime of the app shell, once `ready` (the app data loaded); leader tab only. */
export function useOptionExpiry(env: ServiceEnv, ready: boolean): void {
  const leader = useIsLeader();
  useEffect(() => {
    if (!ready || !leader) return;
    const runner = runnerFor(env);
    const tick = () => void runner.check(nowInJerusalem().date);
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
