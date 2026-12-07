// Boot: single-tab guard (spec §3.4), open the database, load UI settings, then the routed app.
import { QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, HashRouter, Route, Routes } from 'react-router-dom';
import { openDb, type DbClient } from './db/client';
import { takeOverInstance, tryAcquireInstance, type InstanceHandle } from './db/instanceGuard';
import type { DbInfo } from './db/protocol';
import type { ServiceEnv } from './services/core';
import { EnvProvider, queryClient } from './ui/app/env';
import { Layout } from './ui/app/Layout';
import { loadUiState } from './ui/app/uiStore';
import { ConfirmProvider } from './ui/components/Dialog';
import { Button } from './ui/components/ui';
import './ui/i18n';
import { AccountForm } from './ui/screens/accounts/AccountForm';
import { AccountsScreen } from './ui/screens/accounts/AccountsScreen';
import { DashboardScreen } from './ui/screens/dashboard/DashboardScreen';
import { AuditLogScreen } from './ui/screens/data/audit/AuditLogScreen';
import { DataScreen } from './ui/screens/data/DataScreen';
import { DatabaseScreen } from './ui/screens/data/database/DatabaseScreen';
import { SqlConsoleScreen } from './ui/screens/data/sql/SqlConsoleScreen';
import { TablesScreen } from './ui/screens/data/tables/TablesScreen';
import { ImportScreen } from './ui/screens/import/ImportScreen';
import { Placeholder } from './ui/screens/Placeholder';
import { OptionEditor } from './ui/screens/options/OptionEditor';
import { OptionsScreen } from './ui/screens/options/OptionsScreen';
import { StrategiesScreen } from './ui/screens/options/StrategiesScreen';
import { StrategyScreen } from './ui/screens/options/StrategyScreen';
import { PortfolioScreen } from './ui/screens/portfolio/PortfolioScreen';
import { PriceUpdateScreen } from './ui/screens/prices/PriceUpdateScreen';
import { SecuritiesScreen } from './ui/screens/securities/SecuritiesScreen';
import { SecurityForm } from './ui/screens/securities/SecurityForm';
import { StopLossScreen } from './ui/screens/stopLoss/StopLossScreen';
import { ReportsScreen } from './ui/screens/reports/ReportsScreen';
import { TaskForm } from './ui/screens/tasks/TaskForm';
import { TasksScreen } from './ui/screens/tasks/TasksScreen';
import { WatchForm } from './ui/screens/watchlist/WatchForm';
import { WatchlistScreen } from './ui/screens/watchlist/WatchlistScreen';
import { SettingsScreen } from './ui/screens/settings/SettingsScreen';
import { TransactionForm } from './ui/screens/transactions/TransactionForm';
import { TransactionsScreen } from './ui/screens/transactions/TransactionsScreen';

// Dev only: a hot update of this module would open a second database worker while the first
// still holds the OPFS files (opfs-sahpool allows one). Reload the page instead.
import.meta.hot?.accept(() => window.location.reload());

type State =
  | { kind: 'starting' }
  | { kind: 'blocked' }
  | { kind: 'released' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; env: ServiceEnv; info: DbInfo };

function AppRoutes() {
  return (
    <HashRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<DashboardScreen />} />
          <Route path="portfolio" element={<PortfolioScreen />} />
          <Route path="transactions" element={<TransactionsScreen />} />
          <Route path="transactions/new" element={<TransactionForm />} />
          <Route path="transactions/:id" element={<TransactionForm />} />
          <Route path="stop-loss" element={<StopLossScreen />} />
          <Route path="options" element={<OptionsScreen />} />
          <Route path="options/new" element={<OptionEditor />} />
          <Route path="options/strategies" element={<StrategiesScreen />} />
          <Route path="options/strategies/:id" element={<StrategyScreen />} />
          <Route path="options/:id" element={<OptionEditor />} />
          <Route path="watchlist" element={<WatchlistScreen />} />
          <Route path="watchlist/new" element={<WatchForm />} />
          <Route path="watchlist/:id" element={<WatchForm />} />
          <Route path="tasks" element={<TasksScreen />} />
          <Route path="tasks/new" element={<TaskForm />} />
          <Route path="tasks/:id" element={<TaskForm />} />
          <Route path="reports" element={<Navigate to="/reports/activity" replace />} />
          <Route path="reports/:tab" element={<ReportsScreen />} />
          <Route path="securities" element={<SecuritiesScreen />} />
          <Route path="securities/new" element={<SecurityForm />} />
          <Route path="securities/:id" element={<SecurityForm />} />
          <Route path="accounts" element={<AccountsScreen />} />
          <Route path="accounts/new" element={<AccountForm />} />
          <Route path="accounts/:id" element={<AccountForm />} />
          <Route path="prices" element={<PriceUpdateScreen />} />
          <Route path="import" element={<ImportScreen />} />
          <Route path="data" element={<DataScreen />}>
            <Route index element={<Navigate to="/data/tables" replace />} />
            <Route path="tables/:table?" element={<TablesScreen />} />
            <Route path="sql" element={<SqlConsoleScreen />} />
            <Route path="database" element={<DatabaseScreen />} />
            <Route path="audit" element={<AuditLogScreen />} />
            <Route path="*" element={<Navigate to="/data/tables" replace />} />
          </Route>
          <Route path="settings" element={<SettingsScreen />} />
          <Route path="*" element={<Placeholder milestone="—" />} />
        </Route>
      </Routes>
    </HashRouter>
  );
}

export function App() {
  const { t } = useTranslation();
  const [state, setState] = useState<State>({ kind: 'starting' });
  const dbRef = useRef<DbClient | null>(null);
  const handleRef = useRef<InstanceHandle | null>(null);

  const onTakeoverRequested = useCallback(() => {
    const db = dbRef.current;
    dbRef.current = null;
    void (async () => {
      try {
        await db?.close();
      } finally {
        handleRef.current?.release();
        handleRef.current = null;
        setState({ kind: 'released' });
      }
    })();
  }, []);

  const start = useCallback(async (handle: InstanceHandle) => {
    handleRef.current = handle;
    try {
      const { client, info } = await openDb();
      dbRef.current = client;
      await loadUiState(client);
      // Development only: `?seed=test` fills an empty database with test data (src/dev/testData.ts).
      if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('seed') === 'test') {
        const { seedTestData } = await import('./dev/testData');
        if (!(await seedTestData({ db: client }))) console.warn('Test data not added: the database already has accounts.');
        window.history.replaceState(null, '', window.location.pathname + window.location.hash);
      }
      queryClient.clear();
      setState({ kind: 'ready', env: { db: client }, info });
    } catch (err) {
      handle.release();
      handleRef.current = null;
      setState({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    }
  }, []);

  // The connection lives for the whole page lifetime, so start exactly once
  // (StrictMode runs effects twice in development).
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void tryAcquireInstance(onTakeoverRequested).then((handle) => {
      if (handle) void start(handle);
      else setState({ kind: 'blocked' });
    });
  }, [onTakeoverRequested, start]);

  const useHere = useCallback(() => {
    setState({ kind: 'starting' });
    void takeOverInstance(onTakeoverRequested).then(start);
  }, [onTakeoverRequested, start]);

  if (state.kind === 'ready') {
    return (
      <QueryClientProvider client={queryClient}>
        <EnvProvider env={state.env}>
          <ConfirmProvider>
            <AppRoutes />
          </ConfirmProvider>
        </EnvProvider>
      </QueryClientProvider>
    );
  }

  return (
    <main className="mx-auto max-w-xl p-6">
      <h1 className="text-2xl font-semibold">{t('appName')}</h1>
      {state.kind === 'starting' && <p className="mt-6">{t('boot.starting')}</p>}
      {(state.kind === 'blocked' || state.kind === 'released') && (
        <section className="mt-6 rounded border border-amber-400 bg-amber-50 p-4">
          <p>{state.kind === 'blocked' ? t('boot.blocked') : t('boot.released')}</p>
          <Button variant="primary" className="mt-3" onClick={useHere}>
            {t('boot.useHere')}
          </Button>
        </section>
      )}
      {state.kind === 'error' && (
        <section className="mt-6 rounded border border-red-400 bg-red-50 p-4" role="alert">
          <p className="font-medium">{t('boot.failed')}</p>
          <pre className="mt-2 text-sm whitespace-pre-wrap" dir="ltr">
            {state.message}
          </pre>
        </section>
      )}
    </main>
  );
}
