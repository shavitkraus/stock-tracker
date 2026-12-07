// Settings → Backup (spec §13): back up now (.sqlite, optional JSON), last backup, reminder days,
// the backup file location (File System Access) for automatic backups, and restore.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FolderOpen, HardDriveDownload, Info } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { backupStatus, setBackupReminderDays } from '../../../services/backup';
import { useEnv } from '../../app/env';
import { Alert, Button, Card, Checkbox, Field, Input, Ltr } from '../../components/ui';
import { formatDateTime } from '../../format';
import { describeDbError, type DbErrorText } from '../data/database/files';
import { ErrorBox, RestorePanel } from '../data/database/RestorePanel';
import {
  BACKUP_STATUS_KEY,
  BACKUP_TARGET_KEY,
  backupNow,
  backupTargetInfo,
  chooseBackupLocation,
  handleStore,
  parseReminderDays,
  type BackupNowResult,
} from './backupTarget';

const NS = 'backup';

export function BackupSection() {
  const { t } = useTranslation(NS);
  const env = useEnv();
  const client = useQueryClient();
  const status = useQuery({ queryKey: BACKUP_STATUS_KEY, queryFn: () => backupStatus(env) });
  const target = useQuery({ queryKey: BACKUP_TARGET_KEY, queryFn: () => backupTargetInfo() });
  const [withJson, setWithJson] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<DbErrorText | null>(null);
  const [result, setResult] = useState<BackupNowResult | null>(null);
  const [days, setDays] = useState('');
  const [daysError, setDaysError] = useState<string | undefined>();
  const [daysSaved, setDaysSaved] = useState(false);

  useEffect(() => {
    if (status.data) setDays(String(status.data.reminderDays));
  }, [status.data?.reminderDays]); // eslint-disable-line react-hooks/exhaustive-deps

  const refreshStatus = async () => {
    await client.invalidateQueries({ queryKey: BACKUP_STATUS_KEY });
    await client.invalidateQueries({ queryKey: BACKUP_TARGET_KEY });
  };

  async function backUp() {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await backupNow(env, { json: withJson }));
    } catch (err) {
      setError(describeDbError(err, t));
    } finally {
      setBusy(false);
      await refreshStatus();
    }
  }

  async function choose() {
    setError(null);
    try {
      const handle = await chooseBackupLocation();
      if (handle) {
        // Write the first backup there right away (the click still counts as user activation).
        setBusy(true);
        setResult(await backupNow(env, { json: false }));
      }
    } catch (err) {
      setError(describeDbError(err, t));
    } finally {
      setBusy(false);
      await refreshStatus();
    }
  }

  async function forget() {
    await handleStore().clear();
    await refreshStatus();
  }

  async function saveDays() {
    const n = parseReminderDays(days);
    setDaysSaved(false);
    if (n === null) {
      setDaysError(t('settings.daysInvalid'));
      return;
    }
    setDaysError(undefined);
    if (n === status.data?.reminderDays) return;
    await setBackupReminderDays(env, n);
    setDaysSaved(true);
    await refreshStatus();
  }

  const s = status.data;
  const tg = target.data;

  return (
    <Card className="flex flex-col gap-3">
      <h2 id="backup" className="text-base font-semibold">
        {t('settings.title')}
      </h2>
      <Alert kind="info">
        <span className="inline-flex items-start gap-1.5">
          <Info className="mt-0.5 size-4 shrink-0" />
          {t('settings.devicesNote')}
        </span>
      </Alert>

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-slate-600">{t('settings.lastBackup')}</dt>
        <dd data-testid="backup-last">{s ? s.lastAt ? <Ltr>{formatDateTime(s.lastAt)}</Ltr> : t('settings.never') : '…'}</dd>
        <dt className="text-slate-600">{t('settings.lastChange')}</dt>
        <dd>{s ? s.lastChangeAt ? <Ltr>{formatDateTime(s.lastChangeAt)}</Ltr> : '—' : '…'}</dd>
        <dt className="text-slate-600">{t('settings.state')}</dt>
        <dd>
          {s &&
            (s.overdue ? (
              <span className="text-amber-800">{t('settings.stateOverdue')}</span>
            ) : s.changesSinceBackup ? (
              t('settings.stateChanges')
            ) : (
              <span className="text-emerald-800">{t('settings.stateUpToDate')}</span>
            ))}
        </dd>
      </dl>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant="primary" disabled={busy} onClick={() => void backUp()} data-testid="backup-now">
          <HardDriveDownload className="size-4" />
          {busy ? t('backingUp') : t('backUpNow')}
        </Button>
        <Checkbox label={t('settings.alsoJson')} checked={withJson} onChange={(e) => setWithJson(e.target.checked)} />
      </div>
      {result && (
        <Alert kind="success">
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <CheckCircle2 className="size-4" />
            {result.sqlite === 'file' ? t('settings.writtenToFile') : t('settings.downloaded')} <Ltr className="break-all">{result.fileName}</Ltr>
            {result.jsonFileName && (
              <>
                {' + '}
                <Ltr className="break-all">{result.jsonFileName}</Ltr>
              </>
            )}
          </span>
        </Alert>
      )}
      {error && <ErrorBox error={error} />}

      <div className="flex flex-col gap-2 border-t border-slate-100 pt-3">
        <h3 className="text-sm font-semibold">{t('settings.locationTitle')}</h3>
        {tg && !tg.supported && <p className="text-sm text-slate-600">{t('settings.locationUnsupported')}</p>}
        {tg?.supported && (
          <>
            <p className="text-sm text-slate-600">{t('settings.locationIntro')}</p>
            {tg.fileName ? (
              <p className="text-sm">
                {t('settings.locationFile')} <Ltr className="font-mono break-all">{tg.fileName}</Ltr>{' '}
                <span className={tg.permission === 'granted' ? 'text-emerald-800' : 'text-amber-800'}>
                  ({tg.permission === 'granted' ? t('settings.permissionGranted') : t('settings.permissionAsk')})
                </span>
              </p>
            ) : (
              <p className="text-sm text-slate-600">{t('settings.locationNone')}</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button disabled={busy} onClick={() => void choose()} data-testid="backup-choose-location">
                <FolderOpen className="size-4" />
                {tg.fileName ? t('settings.changeLocation') : t('settings.chooseLocation')}
              </Button>
              {tg.fileName && (
                <Button variant="ghost" disabled={busy} onClick={() => void forget()}>
                  {t('settings.forgetLocation')}
                </Button>
              )}
            </div>
          </>
        )}
      </div>

      <div className="flex flex-col gap-2 border-t border-slate-100 pt-3">
        <Field label={t('settings.reminderDays')} hint={daysSaved ? t('settings.daysSaved') : t('settings.reminderHint')} error={daysError} className="max-w-xs">
          {(p) => (
            <Input
              {...p}
              type="number"
              inputMode="numeric"
              min={1}
              max={365}
              dir="ltr"
              value={days}
              onChange={(e) => setDays(e.target.value)}
              onBlur={() => void saveDays()}
              onKeyDown={(e) => e.key === 'Enter' && void saveDays()}
              data-testid="backup-reminder-days"
            />
          )}
        </Field>
      </div>

      <div className="flex flex-col gap-2 border-t border-slate-100 pt-3">
        <h3 className="text-sm font-semibold">{t('restore.title')}</h3>
        <p className="text-sm text-slate-600">
          {t('settings.restoreIntro')}{' '}
          <Link to="/data/database" className="text-blue-700 underline">
            {t('settings.toDatabase')}
          </Link>
        </p>
        <details className="rounded-md border border-slate-200 p-2">
          <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">{t('settings.restoreHere')}</summary>
          <div className="pt-2">
            <RestorePanel showSnapshots={false} />
          </div>
        </details>
      </div>
    </Card>
  );
}
