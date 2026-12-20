// Past imports with Undo (SPEC_ADDENDUM §D.5).
import { useQuery } from '@tanstack/react-query';
import { List, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { listImportBatches, undoImportBatch, type ImportBatch } from '../../../services/import/undo';
import { useEnv, useWrite } from '../../app/env';
import { syncSymbolsQuietly } from '../../app/quotes';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { DateTimeCell } from '../../components/display';
import { Alert, Button, Ltr } from '../../components/ui';
import { describeError } from '../../errors';
import { formatDateTime } from '../../format';
import { NS } from './shared';

export function ImportBatches() {
  const { t } = useTranslation(NS);
  const env = useEnv();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const { run, error, busy } = useWrite();
  const [done, setDone] = useState<string | null>(null);
  const batches = useQuery({ queryKey: ['importBatches'], queryFn: () => listImportBatches(env.db) }).data ?? [];

  async function undo(b: ImportBatch) {
    setDone(null);
    if (!(await confirm({ message: t('history.confirmUndo', { count: b.transactions }), confirmLabel: t('action.undo'), danger: true }))) return;
    const result = await run(async (e) => {
      const r = await undoImportBatch(e, b.id);
      // Deleted securities leave the symbol list (spec §6.4).
      if (r.deletedSecurities > 0) await syncSymbolsQuietly(e);
      return r;
    });
    if (result) setDone(t('history.undoDone', { transactions: result.deletedTransactions, securities: result.deletedSecurities, orders: result.restoredOrders }));
  }

  const columns: Column<ImportBatch>[] = [
    { id: 'date', header: t('history.date'), cell: (b) => <DateTimeCell iso={b.importedAt} />, sortValue: (b) => b.importedAt },
    { id: 'kind', header: t('history.kind'), cell: (b) => t(`history.kindName.${b.kind}`, { defaultValue: b.kind }), sortValue: (b) => b.kind },
    { id: 'file', header: t('history.file'), cell: (b) => <Ltr>{b.fileName ?? ''}</Ltr>, wrap: true, title: (b) => b.fileName },
    {
      id: 'counts',
      header: t('history.counts'),
      align: 'end',
      cell: (b) => <Ltr className="tabular-nums">{`${b.rowsImported ?? 0} / ${b.rowsTotal ?? 0}`}</Ltr>,
    },
    {
      id: 'state',
      header: t('history.state'),
      cell: (b) => (b.undoneAt ? t('history.undone', { when: formatDateTime(b.undoneAt) }) : t('history.active')),
    },
  ];

  return (
    <div className="flex flex-col gap-3">
      {done && <Alert kind="success">{done}</Alert>}
      {error ? <Alert>{describeError(error, t).message}</Alert> : null}
      {batches.length === 0 ? (
        <p className="text-sm text-slate-500">{t('history.empty')}</p>
      ) : (
        <DataTable
          screen="import.history"
          columnChooser={false}
          rows={batches}
          columns={columns}
          rowKey={(b) => b.id}
          defaultSort={{ id: 'date', desc: true }}
          testId="import-history"
          actions={(b) =>
            b.undoneAt ? null : (
              <span className="inline-flex gap-2">
                {b.transactions > 0 && (
                  <Button size="sm" onClick={() => navigate(`/transactions?batch=${b.id}`)} data-testid={`import-show-${b.id}`}>
                    <List className="size-4" />
                    {t('history.show')}
                  </Button>
                )}
                <Button variant="danger" size="sm" disabled={busy} onClick={() => void undo(b)} data-testid={`import-undo-${b.id}`}>
                  <Undo2 className="size-4" />
                  {t('action.undo')}
                </Button>
              </span>
            )
          }
        />
      )}
    </div>
  );
}
