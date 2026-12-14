// Row detail panel (spec §11.1): the full record as a read-only form and as JSON.
import { Copy, CopyPlus, ExternalLink, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Row } from '../../../../db/protocol';
import type { ColumnInfo, LinkLabels, TableInfo } from '../../../../services/dataArea';
import { Modal } from '../../../components/Dialog';
import { Button, cx } from '../../../components/ui';
import { jsonValue, rawText } from '../dataExport';
import { NullMark } from './cells';

export function RowDetail({
  info,
  row,
  editable,
  labels,
  onClose,
  onJump,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  info: TableInfo;
  row: Row;
  editable: boolean;
  /** Names of the rows its foreign keys point to. */
  labels: LinkLabels;
  onClose: () => void;
  onJump: (column: ColumnInfo) => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation('dataArea');
  const [view, setView] = useState<'form' | 'json'>('form');
  const [copied, setCopied] = useState(false);
  const names = info.columns.map((c) => c.name);
  const json = JSON.stringify(Object.fromEntries(names.map((c) => [c, jsonValue(row[c])])), null, 2);
  const key = info.keyColumn ? rawText(row[info.keyColumn]) : '';

  async function copy() {
    try {
      await navigator.clipboard.writeText(json);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Modal
      open
      wide
      onOpenChange={(open) => !open && onClose()}
      title={
        <>
          {t('tables.detailsOf')} <bdi dir="ltr" className="font-mono">{info.keyColumn ? `${info.name} #${key}` : info.name}</bdi>
        </>
      }
      footer={
        editable ? (
          <>
            <Button onClick={onEdit} data-testid="detail-edit">
              <Pencil className="size-4" />
              {t('edit.edit')}
            </Button>
            <Button onClick={onDuplicate}>
              <CopyPlus className="size-4" />
              {t('edit.duplicate')}
            </Button>
            <Button variant="danger" onClick={onDelete}>
              <Trash2 className="size-4" />
              {t('edit.delete')}
            </Button>
          </>
        ) : undefined
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-2" role="group" aria-label={t('tables.viewAs')}>
        {(['form', 'json'] as const).map((v) => (
          <Button key={v} size="sm" variant={view === v ? 'primary' : 'secondary'} aria-pressed={view === v} onClick={() => setView(v)}>
            {t(`tables.${v}`)}
          </Button>
        ))}
        {view === 'json' && (
          <Button size="sm" variant="ghost" onClick={() => void copy()}>
            <Copy className="size-4" />
            {copied ? t('tables.copied') : t('tables.copy')}
          </Button>
        )}
      </div>
      {view === 'form' ? (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[minmax(8rem,max-content)_1fr]">
          {info.columns.map((c) => {
            const v = row[c.name];
            const text = rawText(v);
            return (
              <div key={c.name} className="contents">
                <dt className="pt-2 text-sm font-medium text-slate-700">
                  <bdi dir="ltr" className="font-mono">{c.name}</bdi>
                  <span className="ms-2 text-xs font-normal text-slate-400">
                    <bdi dir="ltr">{c.type || '—'}</bdi>
                  </span>
                </dt>
                <dd className="flex min-w-0 items-start gap-1">
                  <div
                    dir="ltr"
                    className={cx(
                      'min-h-11 w-full min-w-0 rounded-md border border-line bg-slate-50 px-3 py-2 font-mono text-[13px] break-all whitespace-pre-wrap',
                    )}
                  >
                    {v === null || v === undefined ? <NullMark /> : text}
                    {labels[c.name]?.[text] && (
                      <span className="font-sans">
                        {' · '}
                        <bdi>{labels[c.name]![text]}</bdi>
                      </span>
                    )}
                  </div>
                  {c.references && v !== null && v !== undefined && (
                    <Button size="sm" variant="ghost" className="shrink-0" onClick={() => onJump(c)} title={t('tables.fkJump', { table: c.references.table, value: text })}>
                      <ExternalLink className="size-4" />
                      <span className="sr-only">{t('tables.fkJump', { table: c.references.table, value: text })}</span>
                    </Button>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      ) : (
        <pre dir="ltr" className="overflow-auto rounded-md border border-line bg-slate-50 p-3 font-mono text-[13px] whitespace-pre-wrap break-all" data-testid="detail-json">
          {json}
        </pre>
      )}
    </Modal>
  );
}
