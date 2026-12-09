// Audit log viewer (spec §11.3): filters by table, action, origin and date; each entry's before /
// after JSON shown field by field; paging; export.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Row } from '../../../../db/protocol';
import { listTables, readAllRows, readTable } from '../../../../services/dataArea';
import { useEnv } from '../../../app/env';
import { useSavedState } from '../../../app/uiStore';
import { DateRangeFilter, resolveRange } from '../../../components/filters';
import { DateTimeCell } from '../../../components/display';
import { Pager } from '../../../components/Pager';
import { Alert, Button, cx, Select } from '../../../components/ui';
import { describeError } from '../../../errors';
import { exportRows, rawText, type ExportFormat } from '../dataExport';
import { ExportMenu } from '../ExportMenu';
import { DATA_KEY, TABLES_KEY } from '../hooks';
import { NullMark } from '../tables/cells';
import { AUDIT_ACTIONS, AUDIT_ORIGINS, AUDIT_SORT, auditDiff, auditFilters, EMPTY_AUDIT_FILTER, formatAuditTime, type AuditFilterState } from './auditView';

const PAGE_SIZE = 25;

function DiffView({ row }: { row: Row }) {
  const { t } = useTranslation('dataArea');
  const diff = auditDiff(row.before_json, row.after_json);
  const absent = <span className="text-slate-400">{t('audit.absent')}</span>;
  return (
    <div className="flex flex-col gap-2">
      {diff.lines.length > 0 && (
        <div className="relative overflow-x-auto rounded-md border border-line">
          <table className="min-w-full text-sm">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th scope="col" className="px-2 py-1 text-start font-medium">{t('audit.field')}</th>
                <th scope="col" className="px-2 py-1 text-start font-medium">{t('audit.before')}</th>
                <th scope="col" className="px-2 py-1 text-start font-medium">{t('audit.after')}</th>
              </tr>
            </thead>
            <tbody>
              {diff.lines.map((l) => (
                <tr key={l.field} className={cx('border-t border-slate-100 align-top', l.changed && 'bg-amber-50')}>
                  <th scope="row" className="px-2 py-1 text-start font-mono font-normal whitespace-nowrap">
                    {/* Colour is not the only signal: changed fields carry a mark and hidden text. */}
                    {l.changed && (
                      <span aria-hidden className="me-1 font-bold text-amber-700">
                        ≠
                      </span>
                    )}
                    <bdi dir="ltr">{l.field}</bdi>
                    {l.changed && <span className="sr-only"> ({t('audit.changed')})</span>}
                  </th>
                  <td dir="ltr" className="min-w-32 px-2 py-1 font-mono text-[13px] break-all whitespace-pre-wrap text-start">
                    {l.before === undefined ? absent : l.before}
                  </td>
                  <td dir="ltr" className={cx('min-w-32 px-2 py-1 font-mono text-[13px] break-all whitespace-pre-wrap text-start', l.changed && 'font-semibold')}>
                    {l.after === undefined ? absent : l.after}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {[
        ['before', diff.beforeText],
        ['after', diff.afterText],
      ].map(([side, text]) =>
        text ? (
          <div key={side}>
            <div className="text-xs font-medium text-slate-600">{t(`audit.${side}`)}</div>
            <pre dir="ltr" className="overflow-auto rounded-md border border-line bg-slate-50 p-2 font-mono text-[13px] whitespace-pre-wrap break-all">
              {text}
            </pre>
          </div>
        ) : null,
      )}
      {diff.lines.length === 0 && !diff.beforeText && !diff.afterText && <p className="text-sm text-slate-500">{t('audit.noJson')}</p>}
    </div>
  );
}

export function AuditLogScreen() {
  const { t, i18n } = useTranslation('dataArea');
  const env = useEnv();
  const [stored, setFilter] = useSavedState<AuditFilterState>('ui.filters.dataAudit', EMPTY_AUDIT_FILTER);
  const filter = { ...EMPTY_AUDIT_FILTER, ...stored };
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const [exportError, setExportError] = useState<string | null>(null);

  const range = resolveRange({ from: filter.from, to: filter.to });
  // Query keys compare by value, so a new array each render does not refetch.
  const filters = auditFilters({ ...filter, from: range.from, to: range.to });
  const shape = JSON.stringify(filters);
  useEffect(() => setPage(0), [shape]);

  const tables = useQuery({ queryKey: TABLES_KEY, queryFn: () => listTables(env) });
  const tableNames = (tables.data ?? []).filter((x) => x.kind === 'table').map((x) => x.name);

  const query = useQuery({
    queryKey: [DATA_KEY, 'audit', filters, page],
    queryFn: () => readTable(env, { table: 'audit_log', filters, sort: AUDIT_SORT, page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
  const rows = query.data?.rows ?? [];
  const total = query.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const update = (patch: Partial<AuditFilterState>) => setFilter({ ...filter, ...patch });
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function exportData(scope: string, format: ExportFormat) {
    setExportError(null);
    try {
      const r = await readAllRows(env, { table: 'audit_log', filters: scope === 'view' ? filters : [], sort: AUDIT_SORT });
      exportRows(format, scope === 'view' ? 'data_audit_log_view' : 'data_audit_log', r.table.columns.map((c) => c.name), r.rows, i18n.language === 'he');
    } catch (err) {
      setExportError(describeError(err, t).message);
    }
  }

  const selectClass = 'w-full sm:w-44';
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="audit-log">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t('audit.title')}</h2>
        <ExportMenu
          testId="audit-export"
          scopes={[
            { id: 'view', label: t('export.view') },
            { id: 'table', label: t('export.wholeLog') },
          ]}
          onExport={exportData}
        />
      </div>
      <p className="text-sm text-slate-600">{t('audit.intro')}</p>

      <div className="flex flex-wrap items-end gap-2 rounded-lg border border-line bg-white p-3">
        <label className="flex w-full flex-col text-xs text-slate-600 sm:w-auto">
          {t('audit.table')}
          <Select className={cx(selectClass, 'font-mono')} dir="ltr" value={filter.table} onChange={(e) => update({ table: e.target.value })} data-testid="audit-table">
            <option value="">{t('audit.all')}</option>
            {tableNames.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex w-full flex-col text-xs text-slate-600 sm:w-auto">
          {t('audit.action')}
          <Select className={selectClass} value={filter.action} onChange={(e) => update({ action: e.target.value })}>
            <option value="">{t('audit.all')}</option>
            {AUDIT_ACTIONS.map((a) => (
              <option key={a} value={a}>
                {t(`audit.actions.${a}`)}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex w-full flex-col text-xs text-slate-600 sm:w-auto">
          {t('audit.origin')}
          <Select className={selectClass} value={filter.origin} onChange={(e) => update({ origin: e.target.value })}>
            <option value="">{t('audit.all')}</option>
            {AUDIT_ORIGINS.map((o) => (
              <option key={o} value={o}>
                {t(`audit.origins.${o}`)}
              </option>
            ))}
          </Select>
        </label>
        <DateRangeFilter value={{ from: filter.from, to: filter.to }} onChange={(v) => update({ from: v.from, to: v.to })} />
        <Button size="md" variant="ghost" onClick={() => setFilter(EMPTY_AUDIT_FILTER)}>
          {t('audit.clear')}
        </Button>
      </div>
      <p className="text-xs text-slate-500">{t('audit.utcNote')}</p>

      {exportError && <Alert kind="error">{exportError}</Alert>}
      {query.error && <Alert kind="error">{t('tables.readError', { message: describeError(query.error, t).message })}</Alert>}

      <Pager page={Math.min(page, pages - 1)} pages={pages} count={total} onPage={setPage} />

      <div className="relative overflow-x-auto rounded-lg border border-line bg-white" aria-busy={query.isFetching}>
        <table className="min-w-full text-sm">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th scope="col" className="px-2 py-2 text-start font-medium whitespace-nowrap">{t('audit.when')}</th>
              <th scope="col" className="px-2 py-2 text-start font-medium">{t('audit.origin')}</th>
              <th scope="col" className="px-2 py-2 text-start font-medium">{t('audit.action')}</th>
              <th scope="col" className="px-2 py-2 text-start font-medium">{t('audit.table')}</th>
              <th scope="col" className="px-2 py-2 text-start font-medium">{t('audit.row')}</th>
              <th scope="col" className="px-2 py-2">
                <span className="sr-only">{t('audit.changes')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                  {query.isPending ? t('common:common.loading') : t('audit.empty')}
                </td>
              </tr>
            )}
            {rows.map((r) => {
              const id = rawText(r.id);
              const expanded = open.has(id);
              return (
                <Fragment key={id}>
                  <tr className="border-t border-slate-100">
                    <td className="px-2 py-1 font-mono text-[13px] whitespace-nowrap">
                      <DateTimeCell text={formatAuditTime(r.ts)} title={`${rawText(r.ts)} (UTC)`} />
                    </td>
                    <td className="px-2 py-1 whitespace-nowrap">{t(`audit.origins.${rawText(r.origin)}`, { defaultValue: rawText(r.origin) })}</td>
                    <td className="px-2 py-1 whitespace-nowrap">{t(`audit.actions.${rawText(r.action)}`, { defaultValue: rawText(r.action) })}</td>
                    <td className="px-2 py-1 font-mono text-[13px]">
                      <bdi dir="ltr">{rawText(r.table_name)}</bdi>
                    </td>
                    <td className="px-2 py-1 font-mono text-[13px]">{r.row_id === null || r.row_id === undefined ? <NullMark /> : <bdi dir="ltr">{rawText(r.row_id)}</bdi>}</td>
                    <td className="px-1 py-1 whitespace-nowrap">
                      <Button size="sm" variant="ghost" aria-expanded={expanded} aria-controls={`audit-${id}`} onClick={() => toggle(id)}>
                        {expanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
                        {expanded ? t('audit.hide') : t('audit.show')}
                      </Button>
                    </td>
                  </tr>
                  {expanded && (
                    <tr id={`audit-${id}`}>
                      <td colSpan={6} className="bg-slate-50/50 px-2 pb-3">
                        <DiffView row={r} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
