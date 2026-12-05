// Options screen (אופציות, SPEC_ADDENDUM §D.3): options of the accounts in the global account
// filter, with filters (expiry range, underlying, type, side, state; default not expired) that
// are remembered in settings, totals in USD, Excel export, and Close / Edit / Delete per row.
import { Layers, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { accountsInScope } from '../../../domain/portfolio';
import { useAppData } from '../../app/env';
import { useExpiryStatus } from '../../app/optionExpiry';
import { useSavedState, useUi } from '../../app/uiStore';
import { DateRangeFilter, SearchBox } from '../../components/filters';
import { Alert, Button, ScreenHeader, Select } from '../../components/ui';
import { OptionTable } from './OptionTable';
import { defaultOptionFilters, optionRows, rememberSavedOption, savedOption, type OptionFilters } from './optionRows';

export function OptionsScreen() {
  const { t } = useTranslation('options');
  const data = useAppData();
  const navigate = useNavigate();
  const globalAccount = useUi((s) => s.accountFilter);
  const today = nowInJerusalem().date;
  // Only what the owner changed is stored.
  const [saved, setFilters] = useSavedState<Partial<OptionFilters>>('ui.filters.options', {});
  const filters = useMemo<OptionFilters>(() => ({ ...defaultOptionFilters(), ...saved }), [saved]);
  // The option saved last stays visible even when the filters would hide it.
  const [keepId, setKeepId] = useState<number | null>(() => savedOption());
  // Shown once: a later visit to the screen is not pinned to it any more.
  useEffect(() => rememberSavedOption(null), []);
  const expiryFailed = useExpiryStatus((s) => s.failed);
  const patch = (p: Partial<OptionFilters>) => {
    rememberSavedOption(null);
    setKeepId(null);
    setFilters((prev) => ({ ...prev, ...p }));
  };

  const rows = useMemo(
    () =>
      data
        ? optionRows({
            options: data.options,
            securities: data.securityMap,
            strategies: data.strategyMap,
            scope: accountsInScope(data.accounts, globalAccount),
            filters,
            today,
            keepId,
          })
        : [],
    [data, globalAccount, filters, today, keepId],
  );

  if (!data) return <p>{t('common:common.loading')}</p>;

  const newPath = `/options/new${typeof globalAccount === 'number' ? `?account=${globalAccount}` : ''}`;

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('title')}>
        <Button onClick={() => navigate('/options/strategies')} data-testid="options-strategies">
          <Layers className="size-4" />
          {t('strategiesButton')}
        </Button>
        <Button variant="primary" onClick={() => navigate(newPath)} data-testid="options-add">
          <Plus className="size-4" />
          {t('add')}
        </Button>
      </ScreenHeader>

      {expiryFailed && (
        <Alert kind="warning">
          <span data-testid="options-expiry-failed">{t('expiryFailed')}</span>
        </Alert>
      )}

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-3" data-testid="options-filters">
        {/* Not a <label>: SearchBox has its own label. */}
        <div className="flex w-full flex-col text-xs text-slate-600 sm:w-auto">
          <span aria-hidden>{t('filter.underlying')}</span>
          <SearchBox value={filters.underlying} onChange={(underlying) => patch({ underlying })} placeholder={t('filter.underlyingPlaceholder')} />
        </div>
        <label className="flex flex-col text-xs text-slate-600">
          {t('filter.type')}
          <Select value={filters.type} onChange={(e) => patch({ type: e.target.value as OptionFilters['type'] })} className="w-32" data-testid="options-filter-type">
            <option value="ALL">{t('filter.all')}</option>
            <option value="CALL">{t('type.CALL')}</option>
            <option value="PUT">{t('type.PUT')}</option>
          </Select>
        </label>
        <label className="flex flex-col text-xs text-slate-600">
          {t('filter.side')}
          <Select value={filters.side} onChange={(e) => patch({ side: e.target.value as OptionFilters['side'] })} className="w-32" data-testid="options-filter-side">
            <option value="ALL">{t('filter.all')}</option>
            <option value="BUY">{t('side.BUY')}</option>
            <option value="SELL">{t('side.SELL')}</option>
          </Select>
        </label>
        <label className="flex flex-col text-xs text-slate-600">
          {t('filter.state')}
          <Select value={filters.state} onChange={(e) => patch({ state: e.target.value as OptionFilters['state'] })} className="w-36" data-testid="options-filter-state">
            <option value="ALL">{t('filter.all')}</option>
            <option value="NOT_EXPIRED">{t('filter.notExpired')}</option>
            <option value="EXPIRED">{t('filter.expired')}</option>
          </Select>
        </label>
        <fieldset className="flex min-w-0 flex-col gap-1">
          <legend className="text-xs text-slate-600">{t('filter.expiry')}</legend>
          <DateRangeFilter value={filters.expiry} onChange={(expiry) => patch({ expiry })} />
        </fieldset>
        <Button
          variant="ghost"
          onClick={() => {
            rememberSavedOption(null);
            setKeepId(null);
            setFilters({});
          }}
          data-testid="options-filter-reset"
        >
          {t('filter.reset')}
        </Button>
      </div>

      <OptionTable rows={rows} screen="options" exportName="options" testId="options-table" />
    </div>
  );
}
