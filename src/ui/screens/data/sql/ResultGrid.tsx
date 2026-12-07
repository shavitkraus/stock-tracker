// Result grid of the SQL console: real column names, raw values (NULL marked), pages of 100 rows,
// scrolling inside its own box (the page never scrolls sideways). Always LTR, like SQL.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SqlValue } from '../../../../db/protocol';
import { Pager } from '../../../components/Pager';
import { cellText, type ResultTable } from './resultExport';

const PAGE = 100;

function Cell({ v, nullLabel }: { v: SqlValue; nullLabel: string }) {
  if (v === null || v === undefined) {
    return (
      <bdi className="rounded bg-slate-100 px-1 font-sans text-[11px] text-slate-500 italic" dir="auto">
        {nullLabel}
      </bdi>
    );
  }
  const numeric = typeof v === 'number' || typeof v === 'bigint';
  return <span className={numeric ? 'tabular-nums' : undefined}>{cellText(v)}</span>;
}

export function ResultGrid({ result }: { result: ResultTable }) {
  const { t } = useTranslation('sqlConsole');
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(result.rows.length / PAGE));
  const current = Math.min(page, pages - 1);
  const rows = result.rows.slice(current * PAGE, (current + 1) * PAGE);

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {pages > 1 && <Pager page={current} pages={pages} count={result.rows.length} onPage={setPage} />}
      <div className="max-h-[60vh] overflow-auto rounded-lg border border-slate-200 bg-white" dir="ltr" tabIndex={0} aria-label={t('result.gridLabel')} data-testid="sql-result-grid">
        <table className="min-w-full border-collapse font-mono text-xs">
          <thead className="sticky top-0 z-10 bg-slate-100 text-slate-700">
            <tr>
              <th scope="col" className="border-b border-slate-200 px-2 py-1.5 text-end font-normal text-slate-400">
                #
              </th>
              {result.columns.map((c, i) => (
                <th key={i} scope="col" className="border-b border-slate-200 px-2 py-1.5 text-start font-semibold whitespace-nowrap" title={c.declaredType ?? undefined}>
                  {c.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={result.columns.length + 1} className="px-3 py-4 text-center text-slate-500">
                  {t('result.noRows')}
                </td>
              </tr>
            )}
            {rows.map((r, ri) => (
              <tr key={current * PAGE + ri} className="border-b border-slate-100 odd:bg-white even:bg-slate-50/60">
                <td className="px-2 py-1 text-end text-slate-400">{current * PAGE + ri + 1}</td>
                {r.map((v, ci) => (
                  <td
                    key={ci}
                    className={`max-w-[28rem] truncate px-2 py-1 whitespace-nowrap ${typeof v === 'number' || typeof v === 'bigint' ? 'text-end' : 'text-start'}`}
                    title={v === null ? undefined : cellText(v)}
                  >
                    <bdi>
                      <Cell v={v} nullLabel={t('result.null')} />
                    </bdi>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
