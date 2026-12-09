// Data → Database (spec §11.3): download the database as a real .sqlite file (without the GitHub
// token), export every table to one XLSX workbook or a JSON file, and restore from a backup file
// or an automatic snapshot.
import { Database, FileJson, FileSpreadsheet } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { exportAllJson, exportAllSheets, exportDatabaseFile } from '../../../../services/backup';
import { useEnv } from '../../../app/env';
import { Button, Card, ScreenHeader } from '../../../components/ui';
import { downloadWorkbook } from '../../../export/excel';
import { describeDbError, downloadFile, MIME, stampedFileName, type DbErrorText } from './files';
import { ErrorBox, RestorePanel } from './RestorePanel';

const NS = 'backup';

export function DatabaseScreen() {
  const { t, i18n } = useTranslation(NS);
  const env = useEnv();
  const [busy, setBusy] = useState<null | 'sqlite' | 'xlsx' | 'json'>(null);
  const [error, setError] = useState<DbErrorText | null>(null);

  async function run(kind: 'sqlite' | 'xlsx' | 'json') {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'sqlite') {
        const f = await exportDatabaseFile(env);
        downloadFile(f.fileName, f.bytes, MIME.sqlite);
      } else if (kind === 'xlsx') {
        downloadWorkbook('database', await exportAllSheets(env, { rtl: i18n.language === 'he' }));
      } else {
        downloadFile(stampedFileName('database', 'json'), JSON.stringify(await exportAllJson(env), null, 2), MIME.json);
      }
    } catch (err) {
      setError(describeDbError(err, t));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto flex max-w-4xl min-w-0 flex-col gap-4" data-testid="database-screen">
      <ScreenHeader title={t('database.title')} />
      <Card className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t('database.downloadTitle')}</h2>
        <p className="text-sm text-slate-700">{t('database.downloadIntro')}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" disabled={busy !== null} onClick={() => void run('sqlite')} data-testid="download-db">
            <Database className="size-4" />
            {t('database.downloadDb')}
          </Button>
          <Button disabled={busy !== null} onClick={() => void run('xlsx')} data-testid="export-all-xlsx">
            <FileSpreadsheet className="size-4" />
            {t('database.exportXlsx')}
          </Button>
          <Button disabled={busy !== null} onClick={() => void run('json')} data-testid="export-all-json">
            <FileJson className="size-4" />
            {t('database.exportJson')}
          </Button>
        </div>
        {busy && <p className="text-sm text-slate-600">{t('database.preparing')}</p>}
        <p className="text-xs text-slate-500">{t('database.tokenNote')}</p>
        {error && <ErrorBox error={error} />}
      </Card>
      <Card className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t('restore.title')}</h2>
        <RestorePanel />
      </Card>
      <p className="text-sm text-slate-600">
        {t('database.backupHint')}{' '}
        <Link to="/settings#backup" className="text-petrol-700 underline">
          {t('database.toSettings')}
        </Link>
      </p>
    </div>
  );
}
