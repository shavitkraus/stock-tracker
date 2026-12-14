// "Backup overdue" banner (spec §13.2) and the automatic backup after a session with changes.
// Layout mounts BackupReminderBanner once, so the automatic backup hook lives in it too.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HardDriveDownload, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { backupStatus } from '../../services/backup';
import { describeDbError } from '../screens/data/database/files';
import { autoBackup, BACKUP_STATUS_KEY, BACKUP_TARGET_KEY, backupNow, supportsFileSystemAccess } from '../screens/settings/backupTarget';
import { Button, IconButton } from '../components/ui';
import { useEnv } from './env';

/**
 * Writes a fresh backup into the chosen file when the page is hidden (tab switch, app switch,
 * closing) after changes, if the file's permission is still granted. Never prompts.
 */
export function useAutoBackup(): void {
  const env = useEnv();
  const client = useQueryClient();
  const running = useRef(false);
  const lastAttempt = useRef<number | null>(null);
  useEffect(() => {
    if (!supportsFileSystemAccess()) return;
    const run = () => {
      if (running.current) return;
      running.current = true;
      void autoBackup(env, { running: false, lastAttemptAt: lastAttempt.current })
        .then((written) => {
          if (!written) return;
          lastAttempt.current = Date.now();
          void client.invalidateQueries({ queryKey: BACKUP_STATUS_KEY });
        })
        .catch((err: unknown) => {
          lastAttempt.current = Date.now();
          console.warn('Automatic backup failed', err);
        })
        .finally(() => {
          running.current = false;
        });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') run();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', run);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', run);
    };
  }, [env, client]);
}

export function BackupReminderBanner() {
  const { t } = useTranslation('backup');
  const env = useEnv();
  const client = useQueryClient();
  useAutoBackup();
  // Refetched with every other query after each write (useRefresh invalidates all).
  const status = useQuery({ queryKey: BACKUP_STATUS_KEY, queryFn: () => backupStatus(env) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hidden, setHidden] = useState(false);

  if (!status.data?.overdue || hidden) return null;

  async function backUp() {
    setBusy(true);
    setError(null);
    try {
      await backupNow(env, { json: false });
      await client.invalidateQueries({ queryKey: BACKUP_STATUS_KEY });
      await client.invalidateQueries({ queryKey: BACKUP_TARGET_KEY });
    } catch (err) {
      const d = describeDbError(err, t);
      setError(d.detail ? `${d.message} (${d.detail})` : d.message);
    } finally {
      setBusy(false);
    }
  }

  const last = status.data.lastAt;
  return (
    <div role="status" className="mb-3 flex flex-wrap items-center gap-2 border-b border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="backup-banner">
      <HardDriveDownload className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-[1_1_14rem]">
        {last ? t('banner.overdue', { days: status.data.reminderDays, count: status.data.reminderDays }) : t('banner.never')}
        {error && <span className="ms-2 text-red-700">{error}</span>}
      </span>
      <Button size="sm" variant="primary" onClick={() => void backUp()} disabled={busy} data-testid="backup-banner-now">
        {busy ? t('backingUp') : t('backUpNow')}
      </Button>
      <Link to="/settings#backup" className="inline-flex min-h-9 items-center px-1 text-petrol-800 underline">
        {t('banner.settings')}
      </Link>
      <IconButton label={t('banner.dismiss')} onClick={() => setHidden(true)}>
        <X className="size-4" />
      </IconButton>
    </div>
  );
}
