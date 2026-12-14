// One table or view in the Data area (spec §11.1): every column with its real name and raw value,
// per-column filters, global search, multi-column sort, column show / hide / order (remembered
// per table), paging, selection, foreign-key jumps, the row detail panel, export, and — in Edit
// mode on base tables — add, edit, duplicate and delete.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ChevronsUpDown, Columns3, CopyPlus, Filter, PanelRightOpen, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { GITHUB_TOKEN_KEY, type Row, type SqlValue } from '../../../../db/protocol';
import {
  deleteImpact,
  deleteTableRow,
  duplicateDraft,
  readAllRows,
  readTable,
  resolveForeignKey,
  type ColumnInfo,
  type DeleteImpact,
  type SortKey,
  type TableInfo,
} from '../../../../services/dataArea';
import { useEnv, useRefresh } from '../../../app/env';
import { useSavedState } from '../../../app/uiStore';
import { useConfirm } from '../../../components/Dialog';
import { SearchBox } from '../../../components/filters';
import { Pager } from '../../../components/Pager';
import { Alert, Button, cx, IconButton, Select } from '../../../components/ui';
import { describeError } from '../../../errors';
import { exportRows, rawText, type ExportFormat } from '../dataExport';
import { ExportMenu } from '../ExportMenu';
import { canForce, DATA_KEY, useDebounced, useNames } from '../hooks';
import { CellValue, jumpTarget, type FocusState } from './cells';
import {
  buildFilters,
  columnPrefsKey,
  EMPTY_PREFS,
  newFilter,
  normalizePrefs,
  toggleSort,
  validSort,
  visibleColumns,
  type ColumnPrefs,
  type FilterDraft,
} from './grid';
import { ColumnsPanel, FilterPanel, SortBar } from './panels';
import { RowDetail } from './RowDetail';
import { RowEditor, type EditorTarget } from './RowEditor';

export const PAGE_SIZES = [25, 50, 100, 250, 500] as const;

type Notice = { kind: 'success' | 'error'; text: ReactNode };

export function TableBrowser({ info, editMode, focus }: { info: TableInfo; editMode: boolean; focus?: FocusState['focus'] }) {
  const { t, i18n } = useTranslation('dataArea');
  const env = useEnv();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const refresh = useRefresh();
  const names = useNames();

  const all = useMemo(() => info.columns.map((c) => c.name), [info.columns]);
  const colMap = useMemo(() => new Map(info.columns.map((c) => [c.name, c])), [info.columns]);
  const [storedPrefs, setStoredPrefs] = useSavedState<unknown>(columnPrefsKey(info.name), EMPTY_PREFS);
  const prefs = normalizePrefs(storedPrefs);
  const setPrefs = (p: ColumnPrefs) => setStoredPrefs(p);
  const sort = validSort(prefs.sort, all);
  const setSort = (s: SortKey[]) => setPrefs({ ...prefs, sort: s });
  const visible = visibleColumns(all, prefs);

  // A jump from a foreign key opens the table filtered to the referenced row.
  const [drafts, setDrafts] = useState<FilterDraft[]>(() => (focus ? [newFilter(1, focus.column, 'equals', rawText(focus.value))] : []));
  const [showFilters, setShowFilters] = useState(focus !== undefined);
  const [showColumns, setShowColumns] = useState(false);
  const [search, setSearch] = useState('');
  const term = useDebounced(search.trim());
  const [page, setPage] = useState(0);
  const [storedSize, setPageSize] = useSavedState<number>('ui.data.pageSize', 50);
  const pageSize = PAGE_SIZES.includes(storedSize as (typeof PAGE_SIZES)[number]) ? storedSize : 50;
  const [selection, setSelection] = useState<Map<string, Row>>(() => new Map());
  const [detail, setDetail] = useState<Row | null>(focus?.row ?? null);
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const filters = useMemo(() => buildFilters(drafts, all), [drafts, all]);
  const shape = JSON.stringify([filters, term, sort, pageSize]);
  useEffect(() => setPage(0), [shape]);

  const query = useQuery({
    queryKey: [DATA_KEY, 'page', info.name, filters, term, sort, page, pageSize],
    queryFn: () => readTable(env, { table: info.name, filters, search: term, sort, page, pageSize }),
    placeholderData: keepPreviousData,
  });
  const rows = query.data?.rows ?? [];
  const labels = query.data?.labels ?? {};
  const total = query.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  useEffect(() => {
    if (query.data && page >= pages) setPage(pages - 1);
  }, [query.data, page, pages]);

  const editable = editMode && !info.readOnly && info.keyColumn !== null;
  // The GitHub token is managed in Settings only (the service refuses it too).
  const rowEditable = (r: Row) => editable && !(info.name === 'settings' && r.key === GITHUB_TOKEN_KEY);
  const keyOf = (r: Row): SqlValue => (info.keyColumn ? (r[info.keyColumn] ?? null) : null);
  const rowId = (r: Row) => (info.keyColumn ? rawText(r[info.keyColumn]) : JSON.stringify(all.map((c) => rawText(r[c]))));
  const errorText = (err: unknown) => describeError(err, t, names).message;

  const pageIds = rows.map(rowId);
  const allOnPage = pageIds.length > 0 && pageIds.every((id) => selection.has(id));
  function toggleRow(r: Row) {
    const id = rowId(r);
    setSelection((prev) => {
      const next = new Map(prev);
      if (next.has(id)) next.delete(id);
      else next.set(id, r);
      return next;
    });
  }
  function togglePage() {
    setSelection((prev) => {
      const next = new Map(prev);
      rows.forEach((r, i) => (allOnPage ? next.delete(pageIds[i]!) : next.set(pageIds[i]!, r)));
      return next;
    });
  }

  async function jump(column: ColumnInfo, value: SqlValue | undefined) {
    if (value === null || value === undefined) return;
    try {
      const target = await resolveForeignKey(env, info.name, column.name, value);
      if (!target) return;
      const j = jumpTarget(target);
      if (!j) {
        setNotice({ kind: 'error', text: t('tables.fkMissing', { table: target.table, column: target.column, value: rawText(value) }) });
        return;
      }
      setDetail(null);
      navigate(j.to, { state: j.state });
    } catch (err) {
      setNotice({ kind: 'error', text: errorText(err) });
    }
  }

  async function exportData(scope: string, format: ExportFormat) {
    const rtl = i18n.language === 'he';
    try {
      if (scope === 'selected') {
        exportRows(format, `data_${info.name}_selected`, visible, [...selection.values()], rtl);
      } else if (scope === 'view') {
        const r = await readAllRows(env, { table: info.name, filters, search: term, sort });
        exportRows(format, `data_${info.name}_view`, visible, r.rows, rtl);
      } else {
        const r = await readAllRows(env, { table: info.name });
        exportRows(format, `data_${info.name}`, all, r.rows, rtl);
      }
    } catch (err) {
      setNotice({ kind: 'error', text: errorText(err) });
    }
  }

  // ------------------------------------------------------------ edit mode

  function openEdit(r: Row) {
    setDetail(null);
    setEditor({ mode: 'edit', key: keyOf(r), initial: r });
  }

  async function openDuplicate(r: Row) {
    try {
      const draft = await duplicateDraft(env, info.name, keyOf(r));
      setDetail(null);
      setEditor({ mode: 'add', initial: draft, duplicateOf: keyOf(r) });
    } catch (err) {
      setNotice({ kind: 'error', text: errorText(err) });
    }
  }

  function effectLines(impact: DeleteImpact): string[] {
    return impact.effects.map((e) => {
      const p = { count: e.count, table: e.table, column: e.column, action: e.action };
      if (e.action === 'CASCADE') return t('edit.cascade', p);
      if (e.action === 'SET NULL') return t('edit.setNull', p);
      if (e.action === 'RESTRICT' || e.action === 'NO ACTION') return t('edit.restrict', p);
      return t('edit.otherEffect', p);
    });
  }

  async function remove(r: Row) {
    const key = keyOf(r);
    const keyText = rawText(key);
    let impact: DeleteImpact;
    try {
      impact = await deleteImpact(env, info.name, key);
    } catch (err) {
      setNotice({ kind: 'error', text: errorText(err) });
      return;
    }
    const lines = effectLines(impact);
    // The engine may mark its effects as first-level only (field not in the type yet; read defensively).
    const firstLevelOnly = (impact as DeleteImpact & { firstLevelOnly?: boolean }).firstLevelOnly === true;
    if (impact.blocked) {
      setNotice({
        kind: 'error',
        text: (
          <>
            <p>{t('edit.blocked')}</p>
            <ul className="list-disc ps-5">
              {lines.map((l) => (
                <li key={l}>
                  <bdi>{l}</bdi>
                </li>
              ))}
            </ul>
          </>
        ),
      });
      return;
    }
    const ok = await confirm({
      title: <bdi>{t('edit.deleteTitle', { table: info.name, key: keyText })}</bdi>,
      danger: true,
      confirmLabel: t('edit.delete'),
      message: (
        <div className="flex flex-col gap-2">
          <p>{t('edit.deleteMessage')}</p>
          {lines.length ? (
            <ul className="list-disc ps-5 font-medium">
              {lines.map((l) => (
                <li key={l}>
                  <bdi>{l}</bdi>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t('edit.noEffects')}</p>
          )}
          {firstLevelOnly && lines.length > 0 && <p className="text-xs text-slate-600">{t('edit.firstLevelOnly')}</p>}
        </div>
      ),
    });
    if (ok) await doDelete(key, false);
  }

  async function doDelete(key: SqlValue, force: boolean): Promise<void> {
    const keyText = rawText(key);
    try {
      await deleteTableRow(env, info.name, key, { force });
      await refresh();
      setDetail(null);
      setSelection((prev) => {
        const next = new Map(prev);
        next.delete(keyText);
        return next;
      });
      setNotice({ kind: 'success', text: t('edit.deleted', { table: info.name, key: keyText }) });
    } catch (err) {
      await refresh();
      if (!force && canForce(info.name, err)) {
        const ok = await confirm({
          title: t('edit.forceTitle'),
          danger: true,
          confirmLabel: t('edit.forceDelete'),
          message: (
            <div className="flex flex-col gap-2">
              <p>{errorText(err)}</p>
              <p className="font-medium">{t('edit.forceMessage')}</p>
            </div>
          ),
        });
        if (ok) await doDelete(key, true);
        return;
      }
      setNotice({ kind: 'error', text: errorText(err) });
    }
  }

  const readOnlyReason = info.kind === 'table' ? 'noKey' : info.kind;
  const rowCount = query.data?.table.rowCount ?? info.rowCount;

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid={`data-table-${info.name}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex flex-wrap items-baseline gap-2 text-lg font-semibold">
          <bdi dir="ltr" className="font-mono">{info.name}</bdi>
          <span className="text-sm font-normal text-slate-500">
            {t(`kindOne.${info.kind}`)} · {t('tables.rowCount', { count: rowCount })}
          </span>
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          {editable && (
            <Button size="sm" variant="primary" onClick={() => setEditor({ mode: 'add', initial: {} })} data-testid="row-add">
              <Plus className="size-4" />
              {t('edit.add')}
            </Button>
          )}
          <ExportMenu
            testId="data-export"
            scopes={[
              { id: 'view', label: t('export.view') },
              { id: 'table', label: t('export.table') },
              { id: 'selected', label: t('export.selected', { count: selection.size }), disabled: selection.size === 0 },
            ]}
            onExport={exportData}
          />
        </div>
      </div>

      {editMode && !editable && <Alert kind="info">{t(`edit.readOnly.${readOnlyReason}`)}</Alert>}
      {notice && (
        <Alert kind={notice.kind} className="flex items-start justify-between gap-2">
          <div className="min-w-0 break-words">{notice.text}</div>
          <IconButton label={t('common:action.close')} className="-my-1 shrink-0" onClick={() => setNotice(null)}>
            <X className="size-4" />
          </IconButton>
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <SearchBox value={search} onChange={setSearch} placeholder={t('tables.search')} />
        <Button size="sm" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)} data-testid="toggle-filters">
          <Filter className="size-4" />
          {t('tables.filters')}
          {filters.length > 0 && <span className="rounded-full bg-petrol-600 px-1.5 text-xs text-white">{filters.length}</span>}
        </Button>
        <Button size="sm" aria-expanded={showColumns} onClick={() => setShowColumns((v) => !v)} data-testid="toggle-columns">
          <Columns3 className="size-4" />
          {t('tables.columns')}
          {visible.length < all.length && <span className="text-xs text-slate-500">({t('tables.hiddenCount', { count: all.length - visible.length })})</span>}
        </Button>
      </div>
      {showFilters && <FilterPanel columns={info.columns} drafts={drafts} onChange={setDrafts} />}
      {showColumns && <ColumnsPanel all={all} prefs={prefs} onChange={setPrefs} />}
      <SortBar sort={sort} onChange={setSort} />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Pager page={Math.min(page, pages - 1)} pages={pages} count={total} onPage={setPage} />
        <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
          {selection.size > 0 && (
            <>
              <span role="status">{t('tables.selected', { count: selection.size })}</span>
              <Button size="sm" variant="ghost" onClick={() => setSelection(new Map())}>
                {t('tables.clearSelection')}
              </Button>
            </>
          )}
          <label className="inline-flex items-center gap-1">
            {t('tables.pageSize')}
            <Select className="min-h-9 w-20" value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))}>
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </Select>
          </label>
        </div>
      </div>

      {query.error && <Alert kind="error">{t('tables.readError', { message: errorText(query.error) })}</Alert>}

      <div className="max-h-[70vh] overflow-auto rounded-lg border border-line bg-white" aria-busy={query.isFetching}>
        <table className="min-w-full border-collapse text-sm">
          <caption className="sr-only">
            {info.name} — {t('tables.sortHint')}
          </caption>
          <thead className="sticky top-0 z-10 bg-slate-50 text-slate-600">
            <tr>
              <th scope="col" className="w-10 border-b border-line px-2">
                <input type="checkbox" className="size-4 accent-petrol" aria-label={t('tables.selectPage')} checked={allOnPage} onChange={togglePage} disabled={rows.length === 0} />
              </th>
              <th scope="col" className="border-b border-line px-1">
                <span className="sr-only">{t('tables.details')}</span>
              </th>
              {visible.map((name) => {
                const idx = sort.findIndex((s) => s.column === name);
                const s = idx >= 0 ? sort[idx] : undefined;
                return (
                  <th
                    key={name}
                    scope="col"
                    className="border-b border-line px-2 py-1 text-start font-medium whitespace-nowrap"
                    aria-sort={idx === 0 && s ? (s.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    <button
                      type="button"
                      className="inline-flex min-h-9 items-center gap-1 rounded px-1 font-mono hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-petrol"
                      onClick={(e) => setSort(toggleSort(sort, name, e.shiftKey))}
                      title={t('tables.sortHint')}
                    >
                      <bdi dir="ltr">{name}</bdi>
                      {s ? s.dir === 'asc' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" /> : <ChevronsUpDown className="size-3.5 opacity-40" />}
                      {s && sort.length > 1 && <span className="text-xs text-slate-500">{idx + 1}</span>}
                      {s && <span className="sr-only">{t(`tables.${s.dir}`)}</span>}
                    </button>
                  </th>
                );
              })}
              {editable && (
                <th scope="col" className="border-b border-line px-1">
                  <span className="sr-only">{t('tables.actions')}</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={visible.length + (editable ? 3 : 2)} className="px-3 py-6 text-center text-slate-500">
                  {query.isPending ? t('common:common.loading') : t('tables.empty')}
                </td>
              </tr>
            )}
            {rows.map((r, i) => {
              const id = pageIds[i]!;
              const selected = selection.has(id);
              const label = info.keyColumn ? id : String(page * pageSize + i + 1);
              return (
                <tr key={id} className={cx('border-b border-slate-100 last:border-0', selected ? 'bg-petrol-50' : 'bg-white hover:bg-slate-50')}>
                  <td className="px-2">
                    <input type="checkbox" className="size-4 accent-petrol" aria-label={t('tables.selectRow', { key: label })} checked={selected} onChange={() => toggleRow(r)} />
                  </td>
                  <td className="px-1">
                    <IconButton label={t('tables.detailsOfRow', { key: label })} onClick={() => setDetail(r)}>
                      <PanelRightOpen className="size-4 rtl:-scale-x-100" />
                    </IconButton>
                  </td>
                  {visible.map((name) => (
                    <td key={name} className="max-w-96 overflow-hidden px-2 py-1 text-start text-ellipsis whitespace-nowrap">
                      <CellValue value={r[name]} column={colMap.get(name)} onJump={() => void jump(colMap.get(name)!, r[name])} linkLabel={labels[name]?.[rawText(r[name])]} />
                    </td>
                  ))}
                  {editable && !rowEditable(r) && <td className="px-2 text-xs text-slate-500">{t('edit.tokenRow')}</td>}
                  {rowEditable(r) && (
                    <td className="px-1 whitespace-nowrap">
                      <IconButton label={t('edit.editRow', { key: label })} onClick={() => openEdit(r)}>
                        <Pencil className="size-4" />
                      </IconButton>
                      <IconButton label={t('edit.duplicateRow', { key: label })} onClick={() => void openDuplicate(r)}>
                        <CopyPlus className="size-4" />
                      </IconButton>
                      <IconButton label={t('edit.deleteRow', { key: label })} className="text-red-700" onClick={() => void remove(r)}>
                        <Trash2 className="size-4" />
                      </IconButton>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {detail && (
        <RowDetail
          info={info}
          row={detail}
          editable={rowEditable(detail)}
          onClose={() => setDetail(null)}
          labels={labels}
          onJump={(c) => void jump(c, detail[c.name])}
          onEdit={() => openEdit(detail)}
          onDuplicate={() => void openDuplicate(detail)}
          onDelete={() => void remove(detail)}
        />
      )}
      {editor && (
        <RowEditor
          info={info}
          target={editor}
          onClose={() => setEditor(null)}
          onSaved={(key, mode) => {
            setEditor(null);
            setNotice({ kind: 'success', text: t(mode === 'add' ? 'edit.added' : 'edit.saved', { table: info.name, key: rawText(key) }) });
          }}
        />
      )}
    </div>
  );
}
