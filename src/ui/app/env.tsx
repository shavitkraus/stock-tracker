// Database access for components: the service environment, the shared read model and a
// helper that runs a write and refreshes every screen afterwards.
import { QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import type { ServiceEnv } from '../../services/core';
import { loadAppData, type AppData } from '../../services/appData';

const EnvContext = createContext<ServiceEnv | null>(null);

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: Infinity, refetchOnWindowFocus: false, retry: false } },
});

export function EnvProvider({ env, children }: { env: ServiceEnv; children: ReactNode }) {
  return <EnvContext.Provider value={env}>{children}</EnvContext.Provider>;
}

export function useEnv(): ServiceEnv {
  const env = useContext(EnvContext);
  if (!env) throw new Error('useEnv outside EnvProvider');
  return env;
}

export const APP_DATA_KEY = ['appData'] as const;

/** The shared snapshot of every table, holdings and cash. */
export function useAppData(): AppData | undefined {
  const env = useEnv();
  return useQuery({ queryKey: APP_DATA_KEY, queryFn: () => loadAppData(env) }).data;
}

/** Refreshes every query (all screens read the database through queries). */
export function useRefresh(): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(() => client.invalidateQueries(), [client]);
}

/**
 * Runs a write, refreshes the screens, and keeps the error for display. `run` resolves to
 * the write's result, or undefined when it failed (the error is then in `error`).
 */
export function useWrite() {
  const env = useEnv();
  const refresh = useRefresh();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(fn: (env: ServiceEnv) => Promise<T>): Promise<T | undefined> => {
      setBusy(true);
      setError(null);
      try {
        const result = await fn(env);
        await refresh();
        return result;
      } catch (err) {
        setError(err);
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [env, refresh],
  );
  return { run, error, setError, busy };
}
