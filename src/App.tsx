// Boot: join the tabs of the app (src/db/tabs.ts; owner decision 2026-12-07, supersedes the
// single-tab guard of spec §3.4): the first tab owns the database, later tabs go through it.
// Then load the UI settings and show the routed app.
import { QueryClientProvider } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, HashRouter, Route, Routes } from 'react-router-dom';
import { openWorkerTransport, type DbTransport } from './db/client';
import { startTab } from './db/tabs';
import type { ServiceEnv } from './services/core';
import { EnvProvider, queryClient } from './ui/app/env';
import { noteRemoteChange, useInstanceRole } from './ui/app/instanceRole';
import { Layout } from './ui/app/Layout';
import { loadUiState } from './ui/app/uiStore';
import { ConfirmProvider } from './ui/components/Dialog';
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

/** A follower waiting this long for the tab that owns the database shows a hint (and keeps waiting). */
const SLOW_START_MS = 10_000;
const OPEN_ATTEMPTS = 10;
const OPEN_RETRY_MS = 500;

type State =
  | { kind: 'starting' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; env: ServiceEnv };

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

/** Opens the worker; retries for a while, since a leader that just closed may still hold the OPFS files. */
async function openWithRetry(): Promise<DbTransport> {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await openWorkerTransport()).transport;
    } catch (err) {
      if (attempt >= OPEN_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, OPEN_RETRY_MS));
    }
  }
}

export function App() {
  const { t } = useTranslation();
  const [state, setState] = useState<State>({ kind: 'starting' });
  const [slow, setSlow] = useState(false);

  const start = useCallback(async () => {
    const fail = (err: unknown) => setState({ kind: 'error', message: err instanceof Error ? err.message : String(err) });
    const tab = startTab(
      {
        channel: (name) => new BroadcastChannel(name),
        lock: (name, fn) => navigator.locks.request(name, () => fn()),
        open: openWithRetry,
      },
      {
        onRole: (role) => useInstanceRole.setState({ role }),
        onRemoteWrite: (kind) => {
          noteRemoteChange();
          void queryClient.invalidateQueries();
          // A restore replaced everything, the UI settings included.
          if (kind === 'restore') void loadUiState(tab.client).catch((err: unknown) => console.warn('Reloading UI settings failed', err));
        },
        onError: fail,
      },
    );
    const slowTimer = setTimeout(() => setSlow(true), SLOW_START_MS);
    try {
      // Waits until some tab (this one or another) serves the database.
      await loadUiState(tab.client);
      // Development only: `?seed=test` fills an empty database with test data (src/dev/testData.ts).
      if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('seed') === 'test') {
        if (tab.role() === 'leader') {
          const { seedTestData } = await import('./dev/testData');
          if (!(await seedTestData({ db: tab.client }))) console.warn('Test data not added: the database already has accounts.');
        } else {
          console.warn('Test data not added: ?seed=test works only in the tab that owns the database.');
        }
        window.history.replaceState(null, '', window.location.pathname + window.location.hash);
      }
      // Development only: `?save=copy` keeps a copy of this browser's data on this computer.
      if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('save') === 'copy') {
        window.history.replaceState(null, '', window.location.pathname + window.location.hash);
        const { saveCopy } = await import('./dev/loadCopy');
        await saveCopy({ db: tab.client });
      }
      // Development only: `?load=copy` replaces the data with the copy kept on this computer, after a
      // confirmation when there is data here (src/dev/loadCopy.ts).
      if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('load') === 'copy') {
        window.history.replaceState(null, '', window.location.pathname + window.location.hash);
        const { openCopy } = await import('./dev/loadCopy');
        if (await openCopy({ db: tab.client })) await loadUiState(tab.client);
      }
      // Development only: `?clean=test` deletes everything but securities and accounts, after a
      // confirmation and a snapshot (src/dev/clearData.ts).
      if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('clean') === 'test') {
        window.history.replaceState(null, '', window.location.pathname + window.location.hash);
        const { clearData, confirmInBrowser } = await import('./dev/clearData');
        await clearData({ db: tab.client }, confirmInBrowser);
      }
      queryClient.clear();
      setState({ kind: 'ready', env: { db: tab.client } });
    } catch (err) {
      fail(err);
    } finally {
      clearTimeout(slowTimer);
    }
  }, []);

  // The tab takes part for the whole page lifetime, so start exactly once
  // (StrictMode runs effects twice in development).
  const startedRef = useRef(false);
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void start();
  }, [start]);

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
      {state.kind === 'starting' && slow && <p className="mt-2 text-sm text-slate-600">{t('boot.waitingForTab')}</p>}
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
