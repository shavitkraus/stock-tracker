// Schema panel of the SQL console (spec §11.2): tables and views with columns (type, PK, NOT NULL),
// indexes and foreign keys. Clicking a name inserts it into the editor.
import { useQuery } from '@tanstack/react-query';
import { KeyRound, Link2, ListTree, Table2, View } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { schemaInfo, type SchemaTable } from '../../../../services/sqlConsole';
import { useEnv } from '../../../app/env';
import { Input } from '../../../components/ui';
import { sqlIdent } from './editorText';

const NS = 'sqlConsole';
export const SCHEMA_KEY = ['sqlConsole', 'schema'] as const;

function NameButton({ name, onInsert, className, label }: { name: string; onInsert: (text: string) => void; className?: string; label: string }) {
  return (
    <button
      type="button"
      className={`min-h-7 rounded px-1 text-start font-mono text-xs break-all hover:bg-petrol-50 hover:text-petrol-800 focus-visible:outline-2 focus-visible:outline-petrol ${className ?? ''}`}
      onClick={() => onInsert(sqlIdent(name))}
      title={label}
      aria-label={`${label}: ${name}`}
    >
      {name}
    </button>
  );
}

function TableEntry({ table, onInsert }: { table: SchemaTable; onInsert: (text: string) => void }) {
  const { t } = useTranslation(NS);
  const insertLabel = t('schema.insert');
  return (
    <li>
      <details className="group">
        <summary className="flex min-h-9 cursor-pointer items-center gap-1.5 rounded px-1 text-sm hover:bg-slate-50">
          {table.type === 'view' ? <View className="size-3.5 shrink-0 text-slate-500" aria-hidden /> : <Table2 className="size-3.5 shrink-0 text-slate-500" aria-hidden />}
          <span className="font-mono text-xs break-all" dir="ltr">
            {table.name}
          </span>
          <span className="ms-auto text-xs text-slate-400">{table.columns.length}</span>
        </summary>
        <div className="flex flex-col gap-2 ps-5 pb-2" dir="ltr">
          <NameButton name={table.name} onInsert={onInsert} label={insertLabel} className="self-start font-semibold" />
          <ul className="flex flex-col">
            {table.columns.map((c) => (
              <li key={c.name} className="flex flex-wrap items-center gap-1">
                <NameButton name={c.name} onInsert={onInsert} label={insertLabel} />
                <span className="text-[11px] text-slate-500">{c.type || '—'}</span>
                {c.pk > 0 && (
                  <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1 text-[10px] text-amber-900" title={t('schema.pk')}>
                    <KeyRound className="size-3" aria-hidden />
                    PK
                  </span>
                )}
                {c.notNull && (
                  <span className="rounded bg-slate-100 px-1 text-[10px] text-slate-700" title={t('schema.notNull')}>
                    NOT NULL
                  </span>
                )}
              </li>
            ))}
          </ul>
          {table.foreignKeys.length > 0 && (
            <div>
              <div className="text-[11px] font-medium text-slate-600">{t('schema.foreignKeys')}</div>
              <ul className="text-[11px] text-slate-700">
                {table.foreignKeys.map((fk) => (
                  <li key={`${fk.column}-${fk.table}-${fk.to}`} className="flex items-center gap-1 font-mono break-all">
                    <Link2 className="size-3 shrink-0" aria-hidden />
                    {fk.column} → {fk.table}.{fk.to}
                    {fk.onDelete && fk.onDelete !== 'NO ACTION' && <span className="text-slate-500">(ON DELETE {fk.onDelete})</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {table.indexes.length > 0 && (
            <div>
              <div className="text-[11px] font-medium text-slate-600">{t('schema.indexes')}</div>
              <ul className="text-[11px] text-slate-700">
                {table.indexes.map((ix) => (
                  <li key={ix.name} className="flex items-center gap-1 font-mono break-all">
                    <ListTree className="size-3 shrink-0" aria-hidden />
                    {ix.name} ({ix.columns.join(', ')}){ix.unique ? ' UNIQUE' : ''}
                    {ix.partial ? ' WHERE …' : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </details>
    </li>
  );
}

export function SchemaPanel({ onInsert }: { onInsert: (text: string) => void }) {
  const { t } = useTranslation(NS);
  const env = useEnv();
  const schema = useQuery({ queryKey: SCHEMA_KEY, queryFn: () => schemaInfo(env) });
  const [filter, setFilter] = useState('');
  const f = filter.trim().toLowerCase();
  const list = (schema.data ?? []).filter((x) => !f || x.name.toLowerCase().includes(f) || x.columns.some((c) => c.name.toLowerCase().includes(f)));
  const tables = list.filter((x) => x.type === 'table');
  const views = list.filter((x) => x.type === 'view');

  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="sql-schema">
      <Input
        type="search"
        dir="ltr"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
        placeholder={t('schema.filter')}
        aria-label={t('schema.filter')}
      />
      {schema.isLoading && <p className="text-sm text-slate-500">{t('common:common.loading')}</p>}
      {tables.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{t('schema.tables')}</h3>
          <ul>
            {tables.map((x) => (
              <TableEntry key={x.name} table={x} onInsert={onInsert} />
            ))}
          </ul>
        </div>
      )}
      {views.length > 0 && (
        <div>
          <h3 className="text-xs font-semibold tracking-wide text-slate-500 uppercase">{t('schema.views')}</h3>
          <ul>
            {views.map((x) => (
              <TableEntry key={x.name} table={x} onInsert={onInsert} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
