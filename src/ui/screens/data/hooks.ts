// Small hooks shared by the Data-area screens.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import type { AppData } from '../../../services/appData';
import { HoldingIntegrityError } from '../../../services/transactions';
import { APP_DATA_KEY } from '../../app/env';
import type { NameLookup } from '../../errors';

/** The value after it stopped changing for `ms` (typing in a search box queries once). */
export function useDebounced<T>(value: T, ms = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

/**
 * Account and security names for error messages, from the business read model when it is loaded.
 * The Data area does not depend on it: without it, messages show ids.
 */
export function useNames(): NameLookup {
  const client = useQueryClient();
  return useMemo(
    () => ({
      account: (id: number) => client.getQueryData<AppData>(APP_DATA_KEY)?.accountMap.get(id)?.name,
      security: (id: number) => client.getQueryData<AppData>(APP_DATA_KEY)?.securityMap.get(id)?.ticker,
    }),
    [client],
  );
}

/** A refused write that "force" may override: the holdings rule on transactions (§11.1, §20.7). */
export const canForce = (table: string, err: unknown): boolean => table === 'transactions' && err instanceof HoldingIntegrityError;

export const DATA_KEY = 'dataArea';
export const TABLES_KEY = [DATA_KEY, 'tables'] as const;
