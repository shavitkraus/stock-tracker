// Pieces shared by the two import flows.
import { FileUp } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Correction } from '../../../services/import/securitiesCsv';
import { Alert, cx, Ltr } from '../../components/ui';

export const NS = 'import';

export interface PickedFile {
  name: string;
  text: string;
  bytes: ArrayBuffer;
}

/** `<input type="file">` that reads the chosen CSV; with `excel`, also a workbook (from its bytes). */
export function FilePicker({ onFile, testId, excel }: { onFile: (file: PickedFile) => void | Promise<void>; testId: string; excel?: boolean }) {
  const { t } = useTranslation(NS);
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <label
        htmlFor={id}
        className="inline-flex min-h-11 w-fit cursor-pointer items-center gap-2 rounded-md bg-petrol-600 px-4 text-sm font-medium text-white hover:bg-petrol-700"
      >
        <FileUp className="size-4" />
        {t(excel ? 'file.chooseAny' : 'file.choose')}
      </label>
      <input
        id={id}
        type="file"
        accept={excel ? '.csv,.xlsx,.xls,text/csv' : '.csv,text/csv'}
        className="sr-only"
        data-testid={testId}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setError(null);
          try {
            const bytes = await file.arrayBuffer();
            await onFile({ name: file.name, text: new TextDecoder().decode(bytes), bytes });
          } catch (err) {
            setError(t('file.readFailed', { message: err instanceof Error ? err.message : String(err) }));
          }
        }}
      />
      {error && <Alert>{error}</Alert>}
    </div>
  );
}

const STATUS_STYLE: Record<string, string> = {
  new: 'bg-emerald-100 text-emerald-800',
  ready: 'bg-emerald-100 text-emerald-800',
  update: 'bg-petrol-100 text-petrol-800',
  unchanged: 'bg-slate-100 text-slate-600',
  merged: 'bg-slate-100 text-slate-600',
  excluded: 'bg-slate-200 text-slate-700',
  skipped: 'bg-slate-200 text-slate-700',
  duplicate: 'bg-slate-200 text-slate-700',
  error: 'bg-red-100 text-red-800',
  needsChoice: 'bg-amber-100 text-amber-900',
  needsInput: 'bg-amber-100 text-amber-900',
};

export function StatusBadge({ status }: { status: string }) {
  const { t } = useTranslation(NS);
  return (
    <span className={cx('inline-block rounded px-2 py-0.5 text-xs font-medium', STATUS_STYLE[status])} data-status={status}>
      {t(`status.${status}`)}
    </span>
  );
}

/** One line per correction, with its source. */
export function CorrectionList({ corrections }: { corrections: readonly Correction[] }) {
  const { t } = useTranslation(NS);
  if (!corrections.length) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-xs text-petrol-800">
      {corrections.map((c, i) => (
        <li key={i}>
          <Ltr>{t(`correction.${c.kind}`, { from: c.from, to: c.to })}</Ltr>{' '}
          <span className="text-slate-500">({t(`correction.source.${c.source}`)})</span>
        </li>
      ))}
    </ul>
  );
}

export function NoteList({ items, tone = 'slate' }: { items: string[]; tone?: 'slate' | 'amber' | 'red' }) {
  if (!items.length) return null;
  const color = { slate: 'text-slate-600', amber: 'text-amber-800', red: 'text-red-700' }[tone];
  return (
    <ul className={cx('flex flex-col gap-0.5 text-xs', color)}>
      {items.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  );
}

/** Small "label: value" tiles for counts. */
export function Counts({ items }: { items: { label: string; value: number; testId?: string }[] }) {
  return (
    <dl className="flex flex-wrap gap-2">
      {items.map((x) => (
        <div key={x.label} className="rounded-md border border-line bg-slate-50 px-3 py-1.5 text-sm">
          <dt className="text-xs text-slate-500">{x.label}</dt>
          <dd className="font-semibold tabular-nums" data-testid={x.testId}>
            {x.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
