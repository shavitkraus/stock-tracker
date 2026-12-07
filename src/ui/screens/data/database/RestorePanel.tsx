// Restore (spec §11.3, §13.3): from a .sqlite or JSON backup file, or from an automatic snapshot.
// Step 1 preview (schema versions, rows per table, foreign-key problems), step 2 a confirmation
// that all data is replaced (a pre-restore snapshot is kept), step 3 commit. Cancel releases the
// staged copy. Used by the Database page and by Settings → Backup.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FileUp, History, RotateCcw } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GITHUB_TOKEN_KEY, type RestorePreview, type SnapshotInfo } from '../../../../db/protocol';
import { quoteIdent } from '../../../../db/repositories/tables';
import { cancelRestore, commitRestore, listSnapshots, previewRestoreFile, previewRestoreSnapshot } from '../../../../services/backup';
import type { ServiceEnv } from '../../../../services/core';
import { useEnv } from '../../../app/env';
import { loadUiState } from '../../../app/uiStore';
import { useConfirm } from '../../../components/Dialog';
import { Alert, Button, Ltr } from '../../../components/ui';
import { formatDateTime } from '../../../format';
import { describeDbError, readFileBytes, type DbErrorText } from './files';
import { countRows, formatBytes, mustReloadAfter, restoreOutcome, restoreSourceLabel, snapshotsNewestFirst, totalRows, trackRestoreCommit } from './restoreFlow';

const NS = 'backup';
export const SNAPSHOTS_KEY = ['backup', 'snapshots'] as const;

type Source = { kind: 'file'; name: string } | { kind: 'snapshot'; snapshot: SnapshotInfo };

/**
 * Rows per table in the current database, counted like the engine's preview: the GitHub token
 * row is never part of a backup, so it is left out of `settings` here too (an identical backup
 * then shows no difference).
 */
async function currentCounts(env: ServiceEnv, tables: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of tables) {
    try {
      const sql = `SELECT COUNT(*) AS n FROM ${quoteIdent(t)}${t === 'settings' ? ' WHERE key <> ?' : ''}`;
      out[t] = Number((await env.db.exec(sql, t === 'settings' ? [GITHUB_TOKEN_KEY] : undefined))[0]?.n ?? 0);
    } catch {
      // Table not in the current schema (older database): no comparison.
    }
  }
  return out;
}

export function ErrorBox({ error }: { error: DbErrorText }) {
  return (
    <Alert>
      <div>{error.message}</div>
      {error.detail && error.detail !== error.message && (
        <div className="mt-1 font-mono text-xs break-words" dir="ltr">
          {error.detail}
        </div>
      )}
    </Alert>
  );
}

export function RestorePanel({ showSnapshots = true }: { showSnapshots?: boolean }) {
  const { t } = useTranslation(NS);
  const env = useEnv();
  const client = useQueryClient();
  const confirm = useConfirm();
  const fileId = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const snapshots = useQuery({ queryKey: SNAPSHOTS_KEY, queryFn: () => listSnapshots(env), enabled: showSnapshots });
  const [staged, setStaged] = useState<{ source: Source; preview: RestorePreview; current: Record<string, number> } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DbErrorText | null>(null);
  const [done, setDone] = useState<{ total: number; fromVersion: number } | null>(null);
  const [warning, setWarning] = useState<DbErrorText | null>(null);

  // Leaving the page with a staged copy releases it.
  const stagedToken = useRef<string | null>(null);
  stagedToken.current = staged?.preview.token ?? null;
  useEffect(
    () => () => {
      if (stagedToken.current) void cancelRestore(env, stagedToken.current).catch(() => undefined);
    },
    [env],
  );

  async function preview(source: Source, load: () => Promise<RestorePreview>) {
    setBusy(true);
    setError(null);
    setDone(null);
    setWarning(null);
    try {
      if (staged) await cancelRestore(env, staged.preview.token).catch(() => undefined);
      setStaged(null);
      const p = await load();
      setStaged({ source, preview: p, current: await currentCounts(env, Object.keys(p.counts)) });
    } catch (err) {
      setError(describeDbError(err, t));
    } finally {
      setBusy(false);
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    const bytes = await readFileBytes(file);
    await preview({ kind: 'file', name: file.name }, () => previewRestoreFile(env, bytes));
    if (fileInput.current) fileInput.current.value = '';
  }

  async function cancel() {
    if (!staged) return;
    const token = staged.preview.token;
    setStaged(null);
    await cancelRestore(env, token).catch(() => undefined);
  }

  async function commit() {
    if (!staged) return;
    const ok = await confirm({
      title: t('restore.confirmTitle'),
      message: (
        <div className="flex flex-col gap-2">
          <p>{t('restore.confirmReplace')}</p>
          <p>{t('restore.confirmSnapshot')}</p>
          <p className="font-medium">{t('restore.confirmCounts', { count: totalRows(staged.preview.counts) })}</p>
        </div>
      ),
      confirmLabel: t('restore.confirmButton'),
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError(null);
    setWarning(null);
    // Know whether the replacement itself happened: after it, the data IS replaced even if the
    // audit row or the cache rebuild then fails.
    const tracked = trackRestoreCommit(env.db);
    let failed = false;
    let error: unknown;
    try {
      await commitRestore({ ...env, db: tracked.db }, staged.preview.token, restoreSourceLabel(staged.source));
    } catch (err) {
      failed = true;
      error = err;
    }
    const outcome = restoreOutcome({ committed: tracked.committed(), failed, error });
    try {
      if (mustReloadAfter(outcome)) {
        setStaged(null);
        await loadUiState(env.db).catch(() => undefined);
        // Every table changed: drop all cached data. clear() alone would leave the mounted header
        // and banner showing the old data, so inactive queries are removed and active ones reset
        // (data dropped and fetched again).
        client.removeQueries({ type: 'inactive' });
        await client.resetQueries().catch(() => undefined);
      }
      if (outcome.kind === 'failed') setError(describeDbError(outcome.error, t));
      else {
        setDone({ total: totalRows(outcome.result.counts), fromVersion: outcome.result.fromVersion });
        if (outcome.kind === 'restoredWithWarning') setWarning(describeDbError(outcome.error, t));
      }
    } finally {
      setBusy(false);
    }
  }

  const snapList = snapshotsNewestFirst(snapshots.data ?? []);

  return (
    <div className="flex flex-col gap-4" data-testid="restore-panel">
      {!staged && (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-slate-700">{t('restore.intro')}</p>
          <div>
            <input
              ref={fileInput}
              id={fileId}
              type="file"
              accept=".sqlite,.sqlite3,.db,.json,application/json,application/vnd.sqlite3,application/x-sqlite3"
              className="hidden"
              tabIndex={-1}
              aria-hidden
              onChange={(e) => void onFile(e.target.files?.[0])}
              data-testid="restore-file"
            />
            <Button disabled={busy} onClick={() => fileInput.current?.click()}>
              <FileUp className="size-4" />
              {t('restore.chooseFile')}
            </Button>
          </div>
        </div>
      )}

      {showSnapshots && !staged && (
        <div className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold">
            <History className="size-4" />
            {t('restore.snapshotsTitle')}
          </h3>
          <p className="text-xs text-slate-600">{t('restore.snapshotsIntro')}</p>
          {snapList.length === 0 ? (
            <p className="text-sm text-slate-500">{snapshots.isLoading ? t('common:common.loading') : t('restore.noSnapshots')}</p>
          ) : (
            <ul className="divide-y divide-slate-100 rounded-md border border-slate-200" data-testid="snapshot-list">
              {snapList.map((s) => (
                <li key={s.name} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span className="min-w-0">
                    <Ltr>{formatDateTime(s.createdAt)}</Ltr>
                    <span className="ms-2 text-slate-600">{t(`snapshotReason.${s.reason}`, { defaultValue: s.reason })}</span>
                    <span className="ms-2 text-xs text-slate-500">
                      <Ltr>{formatBytes(s.sizeBytes)}</Ltr>
                    </span>
                  </span>
                  <Button size="sm" disabled={busy} onClick={() => void preview({ kind: 'snapshot', snapshot: s }, () => previewRestoreSnapshot(env, s.name))}>
                    <RotateCcw className="size-4" />
                    {t('restore.fromSnapshot')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {busy && <p className="text-sm text-slate-600">{t('restore.working')}</p>}
      {error && <ErrorBox error={error} />}
      {done && (
        <Alert kind="success">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="size-4" />
            {t('restore.done', { count: done.total })}
          </span>
        </Alert>
      )}
      {warning && (
        <Alert kind="warning">
          <div className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
            <div>
              {t('restore.doneWithWarning', { reason: warning.message })}
              {warning.detail && warning.detail !== warning.message && (
                <div className="mt-1 font-mono text-xs break-words" dir="ltr">
                  {warning.detail}
                </div>
              )}
            </div>
          </div>
        </Alert>
      )}

      {staged && (
        <div className="flex flex-col gap-3 rounded-md border border-amber-300 bg-amber-50/40 p-3" data-testid="restore-preview">
          <h3 className="text-sm font-semibold">{t('restore.previewTitle')}</h3>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-600">{t('restore.source')}</dt>
            <dd className="min-w-0 break-words">
              {staged.source.kind === 'file' ? (
                <Ltr>{staged.source.name}</Ltr>
              ) : (
                <>
                  {t('restore.snapshotOf')} <Ltr>{formatDateTime(staged.source.snapshot.createdAt)}</Ltr>
                </>
              )}
            </dd>
            <dt className="text-slate-600">{t('restore.schema')}</dt>
            <dd>
              {staged.preview.fromVersion === staged.preview.toVersion
                ? t('restore.schemaSame', { version: staged.preview.toVersion })
                : t('restore.schemaUpgrade', { from: staged.preview.fromVersion, to: staged.preview.toVersion })}
            </dd>
            <dt className="text-slate-600">{t('restore.total')}</dt>
            <dd>
              <Ltr>{totalRows(staged.preview.counts).toLocaleString('en-US')}</Ltr>
            </dd>
          </dl>
          {staged.preview.foreignKeyProblems > 0 ? (
            <Alert kind="warning">
              <span className="inline-flex items-center gap-1.5">
                <AlertTriangle className="size-4 shrink-0" />
                {t('restore.fkProblems', { count: staged.preview.foreignKeyProblems })}
              </span>
            </Alert>
          ) : (
            <p className="text-sm text-emerald-800">{t('restore.fkOk')}</p>
          )}
          {staged.preview.hadToken && <p className="text-xs text-slate-600">{t('restore.hadToken')}</p>}
          <div className="max-h-72 overflow-auto rounded border border-slate-200 bg-white">
            <table className="w-full text-sm">
              <caption className="sr-only">{t('restore.countsCaption')}</caption>
              <thead className="sticky top-0 bg-slate-50 text-slate-600">
                <tr>
                  <th scope="col" className="px-3 py-1.5 text-start font-medium">
                    {t('restore.table')}
                  </th>
                  <th scope="col" className="px-3 py-1.5 text-end font-medium">
                    {t('restore.inBackup')}
                  </th>
                  <th scope="col" className="px-3 py-1.5 text-end font-medium">
                    {t('restore.now')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {countRows(staged.preview.counts, staged.current).map((r) => (
                  <tr key={r.table} className="border-t border-slate-100">
                    <td className="px-3 py-1">
                      <Ltr className="font-mono text-xs">{r.table}</Ltr>
                    </td>
                    <td className="px-3 py-1 text-end">
                      <Ltr>{r.count.toLocaleString('en-US')}</Ltr>
                    </td>
                    <td className="px-3 py-1 text-end text-slate-500">
                      <Ltr>{r.current === undefined ? '—' : r.current.toLocaleString('en-US')}</Ltr>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" disabled={busy} onClick={() => void commit()} data-testid="restore-commit">
              <AlertTriangle className="size-4" />
              {t('restore.restoreButton')}
            </Button>
            <Button disabled={busy} onClick={() => void cancel()} data-testid="restore-cancel">
              {t('common:action.cancel')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
