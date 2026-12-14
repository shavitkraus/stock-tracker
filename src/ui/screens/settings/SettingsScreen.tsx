// Settings (spec §9.12): language, page size, price polling, GitHub connection and token,
// symbol list status with the manual fallback, storage persistence, rebuild derived data,
// app and schema version, backup and restore (BackupSection, spec §13).
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, RefreshCw, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { BackupSection } from './BackupSection';
import { DEFAULT_OPTION_EXPIRY_DAYS, MAX_OPTION_EXPIRY_DAYS, OPTION_EXPIRY_DAYS_KEY, optionExpiryDays } from '../../../domain/reminders';
import { rebuildDerived } from '../../../services/derived';
import { buildSymbolsFile, detectRepoFromUrl, testConnection, type ConnectionTest } from '../../../services/github';
import { currentSymbols, setGithubToken, SETTING, syncSymbols } from '../../../services/quotesSync';
import { getSetting, setSetting } from '../../../services/settings';
import { useEnv, useRefresh } from '../../app/env';
import { pollNow, updateNowAll, useQuotes } from '../../app/quotes';
import { useSavedState, useUi } from '../../app/uiStore';
import { Alert, Button, Card, Field, Input, Ltr, ScreenHeader, Select } from '../../components/ui';
import { formatDateTime } from '../../format';
import { LANGUAGES, type Language } from '../../i18n';

const NS = 'settings';

function Section({ id, title, children }: { id?: string; title: string; children: React.ReactNode }) {
  return (
    <Card className="flex flex-col gap-3">
      <h2 id={id} className="text-base font-semibold">
        {title}
      </h2>
      {children}
    </Card>
  );
}

function GeneralSection() {
  const { t } = useTranslation(NS);
  const env = useEnv();
  const { language, setLanguage, pageSize, setPageSize } = useUi();
  const [poll, setPoll] = useState<number>(60);
  useEffect(() => {
    void getSetting<number>(env.db, SETTING.pollMinutes).then((v) => v && setPoll(v));
  }, [env]);
  return (
    <Section title={t('general.title')}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('general.language')}>
          {(p) => (
            <Select {...p} value={language} onChange={(e) => setLanguage(e.target.value as Language)} data-testid="settings-language">
              {LANGUAGES.map((l) => (
                <option key={l} value={l}>
                  {t(`common:language.${l}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('general.pageSize')}>
          {(p) => (
            <Select {...p} value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
              {[15, 25, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label={t('general.pollMinutes')} hint={t('general.pollHint')}>
          {(p) => (
            <Select
              {...p}
              value={poll}
              onChange={(e) => {
                const v = Number(e.target.value);
                setPoll(v);
                void setSetting(env.db, SETTING.pollMinutes, v, new Date().toISOString());
              }}
            >
              {[15, 30, 60, 120, 240].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
    </Section>
  );
}

/** Alerts: how many days before its expiry an open option is reminded (empty = no reminder). */
function AlertsSection() {
  const { t } = useTranslation(NS);
  const [stored, setStored] = useSavedState<number | null>(OPTION_EXPIRY_DAYS_KEY, DEFAULT_OPTION_EXPIRY_DAYS);
  const days = optionExpiryDays(stored);
  const [text, setText] = useState(days === null ? '' : String(days));
  const valid = (v: string) => v === '' || (/^\d{1,3}$/.test(v) && Number(v) <= MAX_OPTION_EXPIRY_DAYS);
  return (
    <Section title={t('alerts.title')}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('alerts.optionDays')} hint={t('alerts.optionDaysHint')} error={valid(text.trim()) ? undefined : t('alerts.optionDaysError', { max: MAX_OPTION_EXPIRY_DAYS })}>
          {(p) => (
            <Input
              {...p}
              dir="ltr"
              inputMode="numeric"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                const v = e.target.value.trim();
                if (valid(v)) setStored(v === '' ? null : Number(v));
              }}
              data-testid="settings-option-expiry-days"
            />
          )}
        </Field>
      </div>
    </Section>
  );
}

function GithubSection() {
  const { t } = useTranslation(NS);
  const env = useEnv();
  const detected = detectRepoFromUrl(window.location.href);
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState('');
  const [hasToken, setHasToken] = useState(false);
  const [newToken, setNewToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    void (async () => {
      setOwner((await getSetting<string>(env.db, SETTING.owner)) || detected?.owner || '');
      setRepo((await getSetting<string>(env.db, SETTING.repo)) || detected?.repo || '');
      setHasToken(Boolean(await getSetting<string>(env.db, SETTING.token)));
    })();
    // detected depends only on the page address
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [env]);

  async function save() {
    const now = new Date().toISOString();
    await setSetting(env.db, SETTING.owner, owner.trim(), now);
    await setSetting(env.db, SETTING.repo, repo.trim(), now);
    if (newToken.trim()) {
      // Through setGithubToken: it also vacuums, so the previous token's bytes leave the file.
      await setGithubToken(env, newToken);
      setHasToken(true);
      setNewToken('');
    }
  }

  async function removeToken() {
    await setGithubToken(env, null);
    setHasToken(false);
  }

  async function test() {
    setBusy(true);
    setResult(null);
    try {
      await save();
      const token = (await getSetting<string>(env.db, SETTING.token)) || undefined;
      const r: ConnectionTest = await testConnection({ owner: owner.trim(), repo: repo.trim(), token });
      if (!r.repoFound) setResult({ kind: 'error', text: t('github.repoNotFound') });
      else if (token && !r.canWrite) setResult({ kind: 'error', text: t('github.noWrite') });
      else setResult({ kind: 'ok', text: token ? t('github.okWrite') : t('github.okRead') });
    } catch (err) {
      setResult({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title={t('github.title')}>
      <p className="text-sm text-slate-600">{t('github.intro')}</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={t('github.owner')} hint={detected ? t('github.detected') : undefined}>
          {(p) => <Input {...p} dir="ltr" value={owner} onChange={(e) => setOwner(e.target.value)} onBlur={() => void save()} data-testid="settings-owner" />}
        </Field>
        <Field label={t('github.repo')}>
          {(p) => <Input {...p} dir="ltr" value={repo} onChange={(e) => setRepo(e.target.value)} onBlur={() => void save()} data-testid="settings-repo" />}
        </Field>
        <Field label={t('github.token')} hint={hasToken ? t('github.tokenSaved') : t('github.tokenMissing')}>
          {(p) => (
            <Input
              {...p}
              dir="ltr"
              type="password"
              autoComplete="off"
              placeholder={hasToken ? '••••••••' : ''}
              value={newToken}
              onChange={(e) => setNewToken(e.target.value)}
              data-testid="settings-token"
            />
          )}
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy || !owner || !repo} onClick={() => void test()} data-testid="settings-test">
          {t('github.save')}
        </Button>
        {hasToken && (
          <Button variant="ghost" onClick={() => void removeToken()}>
            {t('github.removeToken')}
          </Button>
        )}
      </div>
      {result && (
        <Alert kind={result.kind === 'ok' ? 'success' : 'error'}>
          <span className="inline-flex items-center gap-1.5">
            {result.kind === 'ok' ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
            {result.text}
          </span>
        </Alert>
      )}
    </Section>
  );
}

function QuotesSection() {
  const { t } = useTranslation(NS);
  const env = useEnv();
  const quotes = useQuotes();
  const symbols = useQuery({
    queryKey: ['settings', 'symbols'],
    queryFn: async () => ({
      current: await currentSymbols(env.db),
      synced: (await getSetting<string[]>(env.db, SETTING.syncedSymbols)) ?? null,
      owner: (await getSetting<string>(env.db, SETTING.owner)) || detectRepoFromUrl(window.location.href)?.owner || '',
      repo: (await getSetting<string>(env.db, SETTING.repo)) || detectRepoFromUrl(window.location.href)?.repo || '',
      token: Boolean(await getSetting<string>(env.db, SETTING.token)),
    }),
  });
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const data = symbols.data;
  const inSync =
    data?.synced !== null && data !== undefined && data.synced.length === data.current.length && data.synced.every((s, i) => s === data.current[i]);
  const editUrl = data?.owner && data.repo ? `https://github.com/${data.owner}/${data.repo}/edit/data/symbols.json` : null;

  async function syncNow() {
    setSyncMsg(null);
    try {
      const token = (await getSetting<string>(env.db, SETTING.token)) || undefined;
      if (!data?.owner || !data.repo) throw new Error(t('common:quotes.noRepo'));
      await syncSymbols(env, { owner: data.owner, repo: data.repo, token }, { force: true });
      setSyncMsg(t('quotes.synced'));
      await symbols.refetch();
    } catch (err) {
      setSyncMsg(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Section id="quotes" title={t('quotes.title')}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-slate-600">{t('quotes.lastFile')}</dt>
        <dd>
          <Ltr>{quotes.generatedAt ? formatDateTime(quotes.generatedAt) : '—'}</Ltr>
        </dd>
        {quotes.lastResult && (
          <>
            <dt className="text-slate-600">{t('quotes.lastResult')}</dt>
            <dd>{t('common:quotes.updated', { updated: quotes.lastResult.updated, failed: quotes.lastResult.failed })}</dd>
          </>
        )}
        <dt className="text-slate-600">{t('quotes.symbols')}</dt>
        <dd>
          {data ? t('quotes.symbolCount', { count: data.current.length }) : '…'}{' '}
          {data && (inSync ? <span className="text-gain">({t('quotes.inSync')})</span> : <span className="text-amber-700">({t('quotes.notSynced')})</span>)}
        </dd>
      </dl>
      {quotes.error && <Alert>{t('common:quotes.failed', { message: quotes.error })}</Alert>}
      {quotes.timedOut && <Alert kind="warning">{t('common:quotes.timeout')}</Alert>}
      {quotes.noRepo && <Alert kind="warning">{t('common:quotes.noRepo')}</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void pollNow(env)} disabled={quotes.busy}>
          <RefreshCw className="size-4" />
          {t('quotes.readNow')}
        </Button>
        <Button variant="primary" onClick={() => void updateNowAll(env)} disabled={quotes.busy} data-testid="settings-update-now">
          <RefreshCw className={quotes.busy ? 'size-4 animate-spin' : 'size-4'} />
          {quotes.busy && quotes.waitingSeconds !== null ? t('common:quotes.updatingFor', { seconds: quotes.waitingSeconds }) : t('common:action.updateNow')}
        </Button>
        {data?.token && !inSync && <Button onClick={() => void syncNow()}>{t('quotes.syncSymbols')}</Button>}
      </div>
      {syncMsg && <Alert kind="info">{syncMsg}</Alert>}
      {data && !data.token && !inSync && (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-slate-700">{t('quotes.manualIntro')}</p>
          <textarea readOnly dir="ltr" className="h-40 w-full rounded-md border border-slate-300 bg-slate-50 p-2 font-mono text-xs" value={buildSymbolsFile(data.current)} />
          {editUrl && (
            <a className="inline-flex items-center gap-1 text-sm text-petrol-700 underline" href={editUrl} target="_blank" rel="noreferrer">
              <ExternalLink className="size-4" />
              {t('quotes.editOnGithub')}
            </a>
          )}
        </div>
      )}
      <p className="text-xs text-slate-500">{t('quotes.staleHelp')}</p>
    </Section>
  );
}

function StorageSection() {
  const { t } = useTranslation(NS);
  const env = useEnv();
  const refresh = useRefresh();
  const info = useQuery({ queryKey: ['settings', 'dbinfo'], queryFn: () => env.db.info() });
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [rebuilt, setRebuilt] = useState<string | null>(null);
  useEffect(() => {
    if (!navigator.storage?.persist) return;
    // First run asks the browser to keep the data (spec §7.8); later calls just report.
    void navigator.storage.persist().then(setPersisted);
  }, []);

  async function rebuild() {
    setRebuilt(null);
    try {
      await env.db.transaction((tx) => rebuildDerived(tx));
      await refresh();
      setRebuilt(t('storage.rebuilt'));
    } catch (err) {
      setRebuilt(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <Section title={t('storage.title')}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-slate-600">{t('storage.persist')}</dt>
        <dd data-testid="settings-persist">{persisted === null ? t('storage.unsupported') : persisted ? t('storage.granted') : t('storage.denied')}</dd>
        <dt className="text-slate-600">{t('storage.engine')}</dt>
        <dd>
          <Ltr>{info.data ? `${info.data.engine} · SQLite ${info.data.sqliteVersion}` : '…'}</Ltr>
        </dd>
        <dt className="text-slate-600">{t('storage.file')}</dt>
        <dd>
          <Ltr>{info.data ? `${info.data.fileName} (${info.data.fileSizeBytes.toLocaleString('en-US')} bytes)` : '…'}</Ltr>
        </dd>
        <dt className="text-slate-600">{t('storage.schema')}</dt>
        <dd data-testid="schema-version">
          <Ltr>{info.data?.userVersion ?? '…'}</Ltr>
        </dd>
        <dt className="text-slate-600">{t('storage.version')}</dt>
        <dd>
          <Ltr>{__APP_VERSION__}</Ltr>
        </dd>
      </dl>
      <div>
        <Button onClick={() => void rebuild()}>{t('storage.rebuild')}</Button>
      </div>
      {rebuilt && <Alert kind="info">{rebuilt}</Alert>}
    </Section>
  );
}

export function SettingsScreen() {
  const { t } = useTranslation(NS);
  const { hash } = useLocation();
  useEffect(() => {
    // `#/settings#quotes`, `#/settings#backup`: scroll to that section.
    const id = /^#(quotes|backup)$/.exec(hash)?.[1];
    if (id) document.getElementById(id)?.scrollIntoView();
  }, [hash]);
  return (
    <div className="mx-auto flex max-w-4xl min-w-0 flex-col gap-4">
      <ScreenHeader title={t('title')} />
      <GeneralSection />
      <AlertsSection />
      <QuotesSection />
      <GithubSection />
      <BackupSection />
      <StorageSection />
    </div>
  );
}
