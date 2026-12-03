// Securities Management (ניהול מניות, spec §9.8).
import { ClipboardList, Eye, FileUp, Pencil, Plus, RefreshCw, Tags, Trash2 } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { toMoney } from '../../../domain/money';
import type { AccountRow, SecurityRow } from '../../../services/appData';
import { deleteSecurity, EXCHANGES } from '../../../services/securities';
import { useAppData, useWrite } from '../../app/env';
import { syncSymbolsQuietly } from '../../app/quotes';
import { useSavedState } from '../../app/uiStore';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { ColorDot, ManualIcon, SecurityPrice } from '../../components/display';
import { SearchBox } from '../../components/filters';
import { Alert, Button, Checkbox, IconButton, Ltr, ScreenHeader, Select } from '../../components/ui';
import { describeError } from '../../errors';
import { formatDateTime } from '../../format';
import { EMPTY_SECURITY_FILTERS, filterSecurities, type SecurityFilters } from './securityFilters';
import { UpdateNowStatus, useUpdateNow } from './UpdateNow';

const TYPES = ['STOCK', 'ETF', 'BOND', 'FUND', 'OTHER'] as const;
const CURRENCIES = ['USD', 'ILS', 'ILA'] as const;

export function SecuritiesScreen() {
  const { t } = useTranslation('securities');
  const data = useAppData();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { run, error } = useWrite();
  const updateNow = useUpdateNow();
  const [filters, setFilters] = useSavedState<SecurityFilters>('ui.filters.securities', EMPTY_SECURITY_FILTERS);
  const f = { ...EMPTY_SECURITY_FILTERS, ...filters };
  const patch = (p: Partial<SecurityFilters>) => setFilters((prev) => ({ ...EMPTY_SECURITY_FILTERS, ...prev, ...p }));

  /** Accounts currently holding each security (quantity > 0). */
  const holders = useMemo(() => {
    const map = new Map<number, AccountRow[]>();
    if (!data) return map;
    for (const h of data.holdings) {
      const account = data.accountMap.get(h.accountId);
      if (!account || !h.quantity.gt(0)) continue;
      const list = map.get(h.securityId) ?? [];
      if (!list.includes(account)) list.push(account);
      map.set(h.securityId, list);
    }
    return map;
  }, [data]);

  const rows = useMemo(
    () => (data ? filterSecurities(data.securities, { ...EMPTY_SECURITY_FILTERS, ...filters }, new Set(holders.keys())) : []),
    [data, holders, filters],
  );

  const sourceLabel = useCallback(
    (s: SecurityRow) => (s.priceSource === 'MANUAL' ? t('common:price.manual') : s.priceSource === 'AUTO' ? t('common:price.auto') : ''),
    [t],
  );

  const columns = useMemo<Column<SecurityRow>[]>(
    () => [
      { id: 'name', header: t('col.name'), cell: (s) => <span className="font-medium">{s.name}</span>, sortValue: (s) => s.name },
      { id: 'ticker', header: t('col.ticker'), cell: (s) => <Ltr>{s.ticker}</Ltr>, sortValue: (s) => s.ticker },
      { id: 'exchange', header: t('col.exchange'), cell: (s) => t(`common:exchange.${s.exchange}`), sortValue: (s) => t(`common:exchange.${s.exchange}`) },
      { id: 'type', header: t('col.type'), cell: (s) => t(`common:securityType.${s.securityType}`), sortValue: (s) => t(`common:securityType.${s.securityType}`) },
      {
        id: 'currency',
        header: t('col.currency'),
        cell: (s) => t(`common:currency.${s.currency}`),
        sortValue: (s) => s.currency,
        exportValue: (s) => t(`common:currency.${s.currency}`),
      },
      { id: 'industry', header: t('col.industry'), cell: (s) => s.industry ?? '', sortValue: (s) => s.industry },
      { id: 'referenceNo', header: t('col.referenceNo'), cell: (s) => <Ltr>{s.referenceNo ?? ''}</Ltr>, sortValue: (s) => s.referenceNo },
      {
        id: 'price',
        header: t('col.price'),
        cell: (s) => <SecurityPrice security={s} />,
        // Numeric sort in the quote unit converted to money units (agorot ÷ 100).
        sortValue: (s) => (s.currentPrice === null ? null : toMoney(s.currentPrice, s.currency).toNumber()),
        // In money as on screen (ILA agorot → ILS), with the on-screen 2–4 decimals.
        exportValue: (s) => (s.currentPrice === null ? null : toMoney(s.currentPrice, s.currency).toDecimalPlaces(6).toNumber()),
        exportFormat: '#,##0.00####',
        align: 'end',
      },
      {
        id: 'updatedAt',
        header: t('col.updatedAt'),
        cell: (s) =>
          s.priceUpdatedAt ? (
            <span className="inline-flex items-center gap-1">
              <Ltr>{formatDateTime(s.priceUpdatedAt)}</Ltr>
              {s.priceSource === 'MANUAL' && <ManualIcon title={t('common:price.manual')} />}
            </span>
          ) : (
            ''
          ),
        sortValue: (s) => s.priceUpdatedAt,
        exportValue: (s) => (s.priceUpdatedAt ? { dateTime: s.priceUpdatedAt } : null),
      },
      {
        id: 'source',
        header: t('col.source'),
        cell: (s) => sourceLabel(s),
        sortValue: (s) => s.priceSource,
        exportValue: (s) => sourceLabel(s) || null,
      },
      {
        id: 'accounts',
        header: t('col.accounts'),
        cell: (s) => (
          <span className="inline-flex flex-wrap items-center gap-1">
            {(holders.get(s.id) ?? []).map((a) => (
              <ColorDot key={a.id} color={a.color} title={a.name} />
            ))}
          </span>
        ),
        sortValue: (s) => holders.get(s.id)?.length ?? 0,
        // The chips are colours; the export lists the account names.
        exportValue: (s) => (holders.get(s.id) ?? []).map((a) => a.name).join(', ') || null,
        align: 'center',
      },
    ],
    [t, holders, sourceLabel],
  );

  if (!data) return <p>{t('common:common.loading')}</p>;

  async function remove(s: SecurityRow) {
    const ok = await confirm({ message: t('delete.message', { name: s.name }), danger: true, confirmLabel: t('common:action.delete') });
    if (ok) await run(async (env) => {
      await deleteSecurity(env, s.id);
      await syncSymbolsQuietly(env);
    });
  }

  const failedClass = 'bg-red-50! text-red-700 hover:bg-red-100!';

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('title')}>
        <Button variant="primary" onClick={() => navigate('/securities/new')} data-testid="security-add">
          <Plus className="size-4" />
          {t('add')}
        </Button>
        <Button onClick={updateNow.start} disabled={updateNow.busy} data-testid="securities-update-all">
          <RefreshCw className={updateNow.busy ? 'size-4 animate-spin' : 'size-4'} />
          {t('updateAll')}
        </Button>
        <Button onClick={() => navigate('/prices')} data-testid="securities-price-update">
          <Tags className="size-4" />
          {t('priceUpdate')}
        </Button>
        <Button onClick={() => navigate('/import')} data-testid="securities-import">
          <FileUp className="size-4" />
          {t('import')}
        </Button>
      </ScreenHeader>

      <UpdateNowStatus requested={updateNow.requested} />
      {error !== null && <Alert>{describeError(error, t).message}</Alert>}

      <div className="flex flex-wrap items-end gap-2">
        <SearchBox value={f.search} onChange={(search) => patch({ search })} placeholder={t('searchPlaceholder')} />
        <FilterSelect label={t('filter.exchange')} value={f.exchange} onChange={(exchange) => patch({ exchange })} testId="filter-exchange"
          options={EXCHANGES.map((x) => [x, t(`common:exchange.${x}`)])} />
        <FilterSelect label={t('filter.type')} value={f.type} onChange={(type) => patch({ type })} testId="filter-type"
          options={TYPES.map((x) => [x, t(`common:securityType.${x}`)])} />
        <FilterSelect label={t('filter.currency')} value={f.currency} onChange={(currency) => patch({ currency })} testId="filter-currency"
          options={CURRENCIES.map((x) => [x, t(`currency.${x}`)])} />
        <label className="flex flex-col text-xs text-slate-600">
          {t('filter.held')}
          <Select className="w-36" value={f.held} onChange={(e) => patch({ held: e.target.value as SecurityFilters['held'] })} data-testid="filter-held">
            <option value="ALL">{t('filter.heldAll')}</option>
            <option value="HELD">{t('filter.heldYes')}</option>
            <option value="NOT_HELD">{t('filter.heldNo')}</option>
          </Select>
        </label>
        <Checkbox label={t('filter.failed')} checked={f.failedOnly} onChange={(e) => patch({ failedOnly: e.target.checked })} data-testid="filter-failed" />
        <Button variant="ghost" onClick={() => setFilters(EMPTY_SECURITY_FILTERS)}>
          {t('filter.clear')}
        </Button>
      </div>

      <p className="text-xs text-slate-500">{t('hint.doubleClick')}</p>
      <DataTable
        screen="securities"
        testId="securities-table"
        exportName="securities"
        rows={rows}
        columns={columns}
        rowKey={(s) => s.id}
        defaultSort={{ id: 'name', desc: false }}
        rowClassName={(s) => (s.priceStatus === 'FAILED' ? failedClass : undefined)}
        rowTitle={(s) => (s.priceStatus === 'FAILED' ? `${t('common:price.failed')}: ${s.priceError ?? ''}` : undefined)}
        onRowDoubleClick={(s) => navigate(`/securities/${s.id}`)}
        actions={(s) => (
          <div className="flex items-center gap-0.5">
            {!s.isCustom && s.quoteSymbol && (
              <IconButton label={t('action.updateNow')} onClick={updateNow.start} disabled={updateNow.busy} data-testid={`security-update-${s.id}`}>
                <RefreshCw className="size-4" />
              </IconButton>
            )}
            <IconButton label={t('action.addTask')} onClick={() => navigate(`/tasks/new?security=${s.id}`)} data-testid={`security-task-${s.id}`}>
              <ClipboardList className="size-4" />
            </IconButton>
            <IconButton label={t('action.addWatch')} onClick={() => navigate(`/watchlist/new?security=${s.id}`)} data-testid={`security-watch-${s.id}`}>
              <Eye className="size-4" />
            </IconButton>
            <IconButton label={t('action.edit')} onClick={() => navigate(`/securities/${s.id}`)} data-testid={`security-edit-${s.id}`}>
              <Pencil className="size-4" />
            </IconButton>
            <IconButton label={t('action.delete')} className="text-red-600" onClick={() => void remove(s)} data-testid={`security-delete-${s.id}`}>
              <Trash2 className="size-4" />
            </IconButton>
          </div>
        )}
      />
    </div>
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
  testId,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: [string, string][];
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <label className="flex flex-col text-xs text-slate-600">
      {label}
      <Select className="w-40" value={value} onChange={(e) => onChange(e.target.value)} data-testid={testId}>
        <option value="ALL">{t('filter.all')}</option>
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </Select>
    </label>
  );
}
