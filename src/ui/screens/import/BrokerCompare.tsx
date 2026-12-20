// Check of a broker statement against the system (SPEC_ADDENDUM §O): what matches, what differs and
// what is on one side only. Nothing is changed here; a line that does not matter can be ignored.
import { EyeOff, Eye, Pencil } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { TxType } from '../../../domain/types';
import type { BrokerFile, BrokerLinks } from '../../../services/import/brokerCsv';
import { compareBroker, type CompareField, type CompareLine, type CompareSide, type CompareStatus } from '../../../services/import/compareBroker';
import type { AccountRow } from '../../../services/appData';
import { useAppData } from '../../app/env';
import { useSavedState } from '../../app/uiStore';
import { DataTable, type Column } from '../../components/DataTable';
import { DateTimeCell, Money, PriceDisplay, Quantity } from '../../components/display';
import { MultiSelect } from '../../components/filters';
import { Alert, Card, cx, Field, Ltr, Select } from '../../components/ui';
import { formatDate } from '../../format';
import { shownAmount, txTypeLabel } from '../../txLabel';
import { Counts, NS } from './shared';

/** File rows and transactions the owner chose to ignore (keys of CompareLine); the import skips them too. */
export const useIgnoredLines = () => useSavedState<string[]>('ui.broker.ignored', NONE);
const NONE: string[] = [];

type View = 'attention' | 'all' | CompareStatus | 'ignored';
const VIEWS: readonly View[] = ['attention', 'all', 'match', 'different', 'onlyFile', 'onlySystem', 'ignored'];
/** Types a statement can hold. */
const TYPES: readonly TxType[] = ['BUY', 'SELL', 'DEPOSIT', 'WITHDRAWAL', 'DIVIDEND', 'TAX', 'FEE', 'FX_CONVERSION'];

const STYLE: Record<CompareStatus, string> = {
  match: 'bg-emerald-100 text-emerald-800',
  different: 'bg-amber-100 text-amber-900',
  onlyFile: 'bg-red-100 text-red-800',
  onlySystem: 'bg-petrol-100 text-petrol-800',
};

export function BrokerCompare({ file, account, links }: { file: BrokerFile; account: AccountRow; links?: BrokerLinks }) {
  const { t } = useTranslation(NS);
  const data = useAppData()!;
  const navigate = useNavigate();
  const [ignored, setIgnored] = useIgnoredLines();
  const [ignoredTypes, setIgnoredTypes] = useSavedState<TxType[]>('ui.broker.ignoredTypes', NO_TYPES);
  const [view, setView] = useState<View>('attention');

  const result = useMemo(
    () => compareBroker(file, { account, securities: data.securities, transactions: data.transactions }, links),
    [file, account, data.securities, data.transactions, links],
  );
  const keys = useMemo(() => new Set(ignored), [ignored]);
  const byType = (l: CompareLine) => l.type !== null && ignoredTypes.includes(l.type);
  const isIgnored = (l: CompareLine) => keys.has(l.key) || byType(l);
  const checked = result.lines.filter((l) => !isIgnored(l));
  const count = (s: CompareStatus) => checked.filter((l) => l.status === s).length;
  const rows = (view === 'ignored' ? result.lines.filter(isIgnored) : checked).filter(
    (l) => view === 'all' || view === 'ignored' || (view === 'attention' ? l.status !== 'match' : l.status === view),
  );

  const unitOf = (s: CompareSide) => (s.securityId === null ? undefined : s.securityId < 0 ? 'ILS' : data.securityMap.get(s.securityId)?.currency) ?? 'USD';
  const tickerOf = (l: CompareLine) => {
    const id = (l.system ?? l.file)?.securityId ?? null;
    return (id === null ? undefined : data.securityMap.get(id)?.ticker) ?? l.symbol ?? '';
  };
  const typeOf = (l: CompareLine) => (l.type ? txTypeLabel(t, l.type, (l.file ?? l.system)?.amount) : (l.fileType ?? ''));
  const value = (s: CompareSide, f: CompareField) => (f === 'date' ? s.date : f === 'commission' ? s.commission || null : s[f]);
  const show = (s: CompareSide, f: CompareField, type: TxType | null): ReactNode => {
    const v = value(s, f);
    if (v === null) return null;
    if (f === 'date') return <Ltr className="tabular-nums">{formatDate(s.date)}</Ltr>;
    if (f === 'quantity') return <Quantity value={s.quantity!} />;
    if (f === 'price') return <PriceDisplay price={s.price} unit={s.securityId === null ? 'ILS' : unitOf(s)} />;
    return <Money value={f === 'amount' ? shownAmount(type, Number(v)) : Number(v)} currency={f === 'amount' ? s.currency : unitOf(s) === 'USD' ? 'USD' : 'ILS'} />;
  };
  /** One value when both sides agree; the file's above the system's when they do not. */
  const fieldColumn = (f: CompareField): Column<CompareLine> => ({
    id: f,
    header: t(`compare.col.${f}`),
    align: f === 'date' ? 'start' : 'end',
    sortValue: (l) => (f === 'date' ? l.rowDate : ((l.file ?? l.system) && value((l.file ?? l.system)!, f)) ?? null),
    noExport: true,
    cell: (l) => {
      if (!l.differences.includes(f)) {
        const side = l.file ?? l.system;
        return side ? show(side, f, l.type) : f === 'date' ? <DateTimeCell date={l.rowDate} time={null} /> : null;
      }
      return (
        <span className="inline-flex flex-col gap-0.5 rounded bg-amber-50 px-1 leading-tight" data-testid={`compare-diff-${f}`}>
          <span>
            <span className="text-xs text-slate-500">{t('compare.inFile')}</span> {show(l.file!, f, l.type) ?? '—'}
          </span>
          <span>
            <span className="text-xs text-slate-500">{t('compare.inSystem')}</span> {show(l.system!, f, l.type) ?? '—'}
          </span>
        </span>
      );
    },
  });
  const exportColumns = (['file', 'system'] as const).flatMap((side) =>
    (['date', 'quantity', 'price', 'commission', 'amount'] as const).map(
      (f): Column<CompareLine> => ({
        id: `${side}-${f}`,
        header: `${t(`compare.col.${f}`)} · ${t(side === 'file' ? 'compare.inFile' : 'compare.inSystem')}`,
        exportOnly: true,
        cell: () => null,
        exportValue: (l) => {
          const s = l[side];
          if (f === 'date') return s ? { date: s.date } : side === 'file' && l.line !== null ? { date: l.rowDate } : null;
          return s ? value(s, f) : null;
        },
      }),
    ),
  );
  const detail = (l: CompareLine): string =>
    [
      l.status === 'different' ? t('compare.differs', { fields: l.differences.map((f) => t(`compare.col.${f}`)).join(', ') }) : null,
      l.reason ? t(`reason.${l.reason}`) : null,
      l.executions > 1 ? t('compare.executions', { count: l.executions }) : null,
    ]
      .filter(Boolean)
      .join(' · ');

  const columns: Column<CompareLine>[] = [
    fieldColumn('date'),
    {
      id: 'status',
      header: t('compare.result'),
      sortValue: (l) => t(`compare.status.${l.status}`),
      cell: (l) => (
        <span className={cx('inline-block rounded px-2 py-0.5 text-xs font-medium', STYLE[l.status])} data-status={l.status}>
          {t(`compare.status.${l.status}`)}
        </span>
      ),
    },
    { id: 'type', header: t('broker.col.type'), sortValue: typeOf, cell: typeOf },
    {
      id: 'ticker',
      header: t('col.ticker'),
      sortValue: tickerOf,
      cell: (l) => (
        <span className="inline-flex flex-col leading-tight">
          <Ltr className="font-medium">{tickerOf(l)}</Ltr>
          {l.description && <Ltr className="max-w-56 truncate text-xs text-slate-500">{l.description}</Ltr>}
        </span>
      ),
    },
    fieldColumn('quantity'),
    fieldColumn('price'),
    fieldColumn('commission'),
    fieldColumn('amount'),
    ...exportColumns,
    { id: 'details', header: t('compare.details'), sortValue: detail, cell: (l) => <span className="text-xs">{detail(l)}</span>, wrap: true },
  ];

  const attention = checked.length - count('match');

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <p className="text-sm text-slate-600">
          {t('compare.hint')} <Ltr>{`${formatDate(result.from)} – ${formatDate(result.to)}`}</Ltr>
        </p>
        <Counts
          items={[
            { label: t('compare.status.match'), value: count('match'), testId: 'compare-match' },
            { label: t('compare.status.different'), value: count('different'), testId: 'compare-different' },
            { label: t('compare.status.onlyFile'), value: count('onlyFile'), testId: 'compare-onlyFile' },
            { label: t('compare.status.onlySystem'), value: count('onlySystem'), testId: 'compare-onlySystem' },
            { label: t('compare.ignored'), value: result.lines.length - checked.length, testId: 'compare-ignored' },
          ]}
        />
        <Alert kind={attention === 0 ? 'success' : 'warning'}>{attention === 0 ? t('compare.allMatch') : t('compare.attention', { count: attention })}</Alert>
        <div className="flex flex-wrap items-end gap-4">
          <Field label={t('filter.status')}>
            {(p) => (
              <Select {...p} className="min-w-52" value={view} onChange={(e) => setView(e.target.value as View)} data-testid="compare-view">
                {VIEWS.map((v) => (
                  <option key={v} value={v}>
                    {t(v === 'attention' || v === 'all' || v === 'ignored' ? `compare.view.${v}` : `compare.status.${v}`)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <div className="flex flex-col gap-1 text-sm">
            <span aria-hidden="true">{t('compare.ignoreTypes')}</span>
            <MultiSelect
              label={t('compare.ignoreTypes')}
              emptyLabel={t('compare.ignoreNone')}
              className="w-52"
              options={TYPES.map((ty) => ({ value: ty, label: t(`common:txType.${ty}`) }))}
              value={ignoredTypes}
              onChange={setIgnoredTypes}
              testId="compare-ignore-types"
            />
          </div>
        </div>
      </Card>

      <DataTable
        screen="import.compare"
        exportName="broker_compare"
        rows={rows}
        columns={columns}
        rowKey={(l) => `${l.key}:${l.txId ?? ''}`}
        defaultSort={{ id: 'date', desc: false }}
        rowClassName={(l) => (isIgnored(l) ? 'text-slate-400' : undefined)}
        testId="compare-table"
        rowActions={(l) => [
          // A line ignored by its type is brought back with the type's own filter.
          ...(byType(l)
            ? []
            : [
                {
                  id: 'ignore',
                  label: t(keys.has(l.key) ? 'compare.unignore' : 'compare.ignore'),
                  icon: keys.has(l.key) ? <Eye className="size-4" /> : <EyeOff className="size-4" />,
                  onSelect: () => setIgnored((prev) => (prev.includes(l.key) ? prev.filter((k) => k !== l.key) : [...prev, l.key])),
                  testId: `compare-ignore-${l.line ?? `tx${l.txId}`}`,
                  primary: true,
                },
              ]),
          ...(l.txId !== null
            ? [{ id: 'edit', label: t('compare.open'), icon: <Pencil className="size-4" />, onSelect: () => navigate(`/transactions/${l.txId}`), testId: `compare-edit-${l.txId}` }]
            : []),
        ]}
      />
    </div>
  );
}

const NO_TYPES: TxType[] = [];
