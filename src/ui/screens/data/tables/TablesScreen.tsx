// Tables tab of the Data area (spec §11.1): the list of tables and views with row counts, the
// Edit mode switch, and the browser of the chosen table.
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom';
import { listTables, type TableInfo, type TableKind } from '../../../../services/dataArea';
import { useEnv } from '../../../app/env';
import { useSavedState } from '../../../app/uiStore';
import { Alert, cx, Select } from '../../../components/ui';
import { describeError } from '../../../errors';
import { TABLES_KEY } from '../hooks';
import type { FocusState } from './cells';
import { TableBrowser } from './TableBrowser';

const KIND_ORDER: readonly TableKind[] = ['table', 'audit', 'cache', 'view'];

const tablePath = (name: string) => `/data/tables/${encodeURIComponent(name)}`;

function groups(tables: readonly TableInfo[]): [TableKind, TableInfo[]][] {
  return KIND_ORDER.map((k): [TableKind, TableInfo[]] => [k, tables.filter((x) => x.kind === k)]).filter(([, list]) => list.length > 0);
}

function TableList({ tables, current }: { tables: readonly TableInfo[]; current: string | undefined }) {
  const { t } = useTranslation('dataArea');
  const navigate = useNavigate();
  return (
    <>
      {/* Phones and tablets: one select above the grid. */}
      <label className="flex flex-col gap-1 text-sm font-medium text-slate-700 lg:hidden">
        {t('tables.pick')}
        <Select dir="ltr" className="font-mono" value={current ?? ''} onChange={(e) => navigate(tablePath(e.target.value))} data-testid="table-select">
          {groups(tables).map(([kind, list]) => (
            <optgroup key={kind} label={t(`kind.${kind}`)}>
              {list.map((x) => (
                <option key={x.name} value={x.name}>
                  {x.name} ({x.rowCount})
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </label>
      {/* Wide screens: a sidebar. */}
      <nav aria-label={t('tables.list')} className="hidden w-60 shrink-0 self-start rounded-lg border border-slate-200 bg-white p-2 lg:block">
        {groups(tables).map(([kind, list]) => (
          <section key={kind} className="mb-2 last:mb-0">
            <h2 className="px-2 py-1 text-xs font-semibold tracking-wide text-slate-500 uppercase">{t(`kind.${kind}`)}</h2>
            <ul>
              {list.map((x) => (
                <li key={x.name}>
                  <NavLink
                    to={tablePath(x.name)}
                    className={({ isActive }) =>
                      cx(
                        'flex min-h-9 items-center justify-between gap-2 rounded-md px-2 text-sm',
                        isActive ? 'bg-blue-50 font-medium text-blue-700' : 'text-slate-700 hover:bg-slate-100',
                      )
                    }
                    data-testid={`table-link-${x.name}`}
                  >
                    <bdi dir="ltr" className="truncate font-mono">{x.name}</bdi>
                    <span className="shrink-0 text-xs text-slate-500" aria-label={t('tables.rowCount', { count: x.rowCount })}>
                      <bdi dir="ltr">{x.rowCount.toLocaleString('en-US')}</bdi>
                    </span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
    </>
  );
}

/** The Edit mode switch: off by default (every visit), amber and with a warning when on. */
function EditSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const { t } = useTranslation('dataArea');
  return (
    <div className={cx('flex flex-col gap-2 rounded-lg border p-3', on ? 'border-amber-400 bg-amber-50' : 'border-slate-200 bg-white')}>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        onClick={() => onChange(!on)}
        className="inline-flex min-h-11 items-center gap-3 self-start rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
        data-testid="edit-mode"
      >
        <span className={cx('relative inline-flex h-6 w-11 shrink-0 rounded-full transition-colors', on ? 'bg-amber-500' : 'bg-slate-300')}>
          <span className={cx('absolute top-0.5 size-5 rounded-full bg-white shadow transition-all', on ? 'start-[1.375rem]' : 'start-0.5')} />
        </span>
        {on && <AlertTriangle className="size-4 text-amber-700" aria-hidden />}
        {t('edit.mode')}: {on ? t('edit.on') : t('edit.off')}
      </button>
      {on && <p className="text-sm text-amber-900">{t('edit.warning')}</p>}
    </div>
  );
}

export function TablesScreen() {
  const { t } = useTranslation('dataArea');
  const env = useEnv();
  const { table } = useParams();
  const location = useLocation();
  const [lastTable, setLastTable] = useSavedState<string | null>('ui.data.table', null);
  const [editMode, setEditMode] = useState(false);
  const tables = useQuery({ queryKey: TABLES_KEY, queryFn: () => listTables(env) });

  useEffect(() => {
    if (table && table !== lastTable) setLastTable(table);
  }, [table, lastTable, setLastTable]);

  if (tables.error) return <Alert kind="error">{t('tables.readError', { message: describeError(tables.error, t).message })}</Alert>;
  if (!tables.data) return <p className="text-slate-500">{t('common:common.loading')}</p>;

  if (!table) {
    const target = tables.data.find((x) => x.name === lastTable)?.name ?? tables.data[0]?.name;
    return target ? <Navigate to={tablePath(target)} replace /> : <p className="text-slate-500">{t('tables.empty')}</p>;
  }

  const info = tables.data.find((x) => x.name === table);
  const focus = (location.state as FocusState | null)?.focus;

  return (
    <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-start">
      <TableList tables={tables.data} current={table} />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <EditSwitch on={editMode} onChange={setEditMode} />
        {info ? (
          // A new browser per table and per jump: filters, page and selection start fresh.
          <TableBrowser key={`${info.name}:${location.key}`} info={info} editMode={editMode} focus={focus} />
        ) : (
          <Alert kind="error">{t('tables.unknown', { name: table })}</Alert>
        )}
      </div>
    </div>
  );
}
