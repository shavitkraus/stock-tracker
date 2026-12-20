// My Portfolio (התיק שלי, spec §9.2): holdings of the accounts in the global filter, totals in ILS
// and USD, cash and the rate in the header strip, row actions, open options, Excel export.
// Figures come from usePortfolio(), the same computation as the Dashboard (§20.15); the search box
// filters the rows shown, never the totals.
import { ClipboardList, ExternalLink, Minus, Plus, ShieldAlert } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { dec, moneyCurrencyOf, round6, roundMoney, toMoney, type Decimal } from '../../../domain/money';
import { isPastExpiry, optionDisplayName, optionTotal } from '../../../domain/options';
import { orderDisplayStatus } from '../../../domain/orders';
import type { HoldingRow } from '../../../domain/portfolio';
import type { OptionPosition } from '../../../domain/types';
import { useAppData } from '../../app/env';
import { usePortfolio } from '../../app/portfolio';
import { useSavedState } from '../../app/uiStore';
import { DataTable, type Column, type TotalsRow } from '../../components/DataTable';
import { AccountChip, CurrencySymbol, DateTimeCell, Money, Pct, PriceDisplay, Quantity, SecurityCell, SecurityPrice, Stat, StatStrip } from '../../components/display';
import { SearchBox } from '../../components/filters';
import { Alert, Ltr, ScreenHeader, cx } from '../../components/ui';
import { formatDate } from '../../format';
import { holdingKey, stopLossByHolding } from './stopLoss';

const MONEY_FMT = '#,##0.00';
const QTY_FMT = '#,##0.######';
const PCT_FMT = '0.00';

const money = (x: Decimal | null | undefined): number | null => (x ? roundMoney(x).toNumber() : null);

export function PortfolioScreen() {
  const { t } = useTranslation('portfolio');
  const data = useAppData();
  const view = usePortfolio();
  const navigate = useNavigate();
  const [saved, setSaved] = useSavedState<{ search: string }>('ui.filters.portfolio', { search: '' });
  const search = saved.search ?? '';
  const today = nowInJerusalem().date;

  const stopLoss = useMemo(() => stopLossByHolding(data?.transactions ?? [], today), [data, today]);

  const rows = useMemo(() => {
    const list = (view?.rows ?? []).filter((r) => !r.quantity.isZero());
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter((r) => r.security.name.toLowerCase().includes(q) || r.security.ticker.toLowerCase().includes(q));
  }, [view, search]);

  const openOptions = useMemo(
    () => (data && view ? data.options.filter((o) => o.closePrice === null && !isPastExpiry(o, today) && view.scope.has(o.accountId)) : []),
    [data, view, today],
  );

  const hideConverted = view?.rateMissing ?? true;

  const columns = useMemo<Column<HoldingRow>[]>(() => {
    const sec = (r: HoldingRow) => data?.securityMap.get(r.securityId);
    const account = (r: HoldingRow) => data?.accountMap.get(r.accountId);
    const sl = (r: HoldingRow) => stopLoss.get(holdingKey(r.accountId, r.securityId));
    return [
      {
        id: 'account',
        header: t('col.account'),
        cell: (r) => <AccountChip account={account(r)} />,
        sortValue: (r) => account(r)?.name,
      },
      // Ticker and name share one column on screen; the export keeps them apart.
      {
        id: 'security',
        header: `${t('col.ticker')} / ${t('col.name')}`,
        cell: (r) => <SecurityCell ticker={r.security.ticker} name={r.security.name} />,
        sortValue: (r) => r.security.ticker,
        noExport: true,
      },
      { id: 'name', header: t('col.name'), cell: () => null, sortValue: (r) => r.security.name, exportOnly: true },
      { id: 'ticker', header: t('col.ticker'), cell: () => null, sortValue: (r) => r.security.ticker, exportOnly: true },
      {
        id: 'currency',
        header: t('col.currency'),
        cell: (r) => <CurrencySymbol currency={r.security.currency} />,
        sortValue: (r) => moneyCurrencyOf(r.security.currency),
        exportValue: (r) => t(`common:currency.${moneyCurrencyOf(r.security.currency)}`),
        align: 'center',
        compact: 'hide',
      },
      {
        id: 'exchange',
        header: t('col.exchange'),
        cell: (r) => t(`common:exchange.${r.security.exchange}`),
        sortValue: (r) => t(`common:exchange.${r.security.exchange}`),
        compact: 'hide',
      },
      {
        id: 'type',
        header: t('col.type'),
        cell: (r) => (sec(r) ? t(`common:securityType.${sec(r)!.securityType}`) : ''),
        sortValue: (r) => (sec(r) ? t(`common:securityType.${sec(r)!.securityType}`) : null),
        compact: 'hide',
      },
      { id: 'industry', header: t('col.industry'), cell: (r) => sec(r)?.industry ?? '', sortValue: (r) => sec(r)?.industry, wrap: true, compact: 'hide' },
      {
        id: 'referenceNo',
        header: t('col.referenceNo'),
        cell: (r) => <Ltr>{sec(r)?.referenceNo ?? ''}</Ltr>,
        sortValue: (r) => sec(r)?.referenceNo,
        compact: 'hide',
      },
      {
        id: 'firstEntry',
        compact: 'hide',
        header: t('col.firstEntry'),
        cell: (r) => <Ltr>{formatDate(r.firstEntryDate)}</Ltr>,
        sortValue: (r) => r.firstEntryDate,
      },
      {
        id: 'quantity',
        header: t('col.quantity'),
        cell: (r) => (
          <span className="inline-flex flex-col items-end leading-tight">
            <Quantity value={r.quantity} />
            {r.quantity.lt(0) && <span className="text-xs text-slate-500">{t('short')}</span>}
          </span>
        ),
        sortValue: (r) => r.quantity.toNumber(),
        exportFormat: QTY_FMT,
        align: 'end',
      },
      {
        id: 'avgCost',
        header: t('col.avgCost'),
        cell: (r) => <PriceDisplay price={r.avgCost} unit={r.security.currency} />,
        sortValue: (r) => toMoney(r.avgCost, r.security.currency).toNumber(),
        exportValue: (r) => round6(toMoney(r.avgCost, r.security.currency)).toNumber(),
        exportFormat: '#,##0.00####',
        align: 'end',
      },
      {
        id: 'cost',
        header: t('col.cost'),
        cell: (r) => <Money value={r.purchaseCost} currency={r.moneyCurrency} />,
        sortValue: (r) => r.purchaseCost.toNumber(),
        exportValue: (r) => money(r.purchaseCost),
        exportFormat: MONEY_FMT,
        align: 'end',
        compact: 'hide',
      },
      {
        id: 'price',
        header: t('col.price'),
        cell: (r) => (sec(r) ? <SecurityPrice security={sec(r)!} /> : null),
        sortValue: (r) => (r.security.currentPrice === null ? null : toMoney(r.security.currentPrice, r.security.currency).toNumber()),
        exportFormat: '#,##0.00####',
        align: 'end',
      },
      {
        id: 'priceUpdatedAt',
        header: t('col.priceUpdatedAt'),
        cell: (r) => <DateTimeCell iso={sec(r)?.priceUpdatedAt} />,
        sortValue: (r) => sec(r)?.priceUpdatedAt,
        compact: 'hide',
      },
      {
        id: 'value',
        header: t('col.value'),
        cell: (r) => <Money value={r.marketValue} currency={r.moneyCurrency} />,
        sortValue: (r) => r.marketValue?.toNumber(),
        exportValue: (r) => money(r.marketValue),
        exportFormat: MONEY_FMT,
        align: 'end',
      },
      {
        id: 'pl',
        header: t('col.pl'),
        cell: (r) => <Money value={r.profitLoss} currency={r.moneyCurrency} change />,
        sortValue: (r) => r.profitLoss?.toNumber(),
        exportValue: (r) => money(r.profitLoss),
        exportFormat: MONEY_FMT,
        align: 'end',
      },
      {
        id: 'plPct',
        header: t('col.plPct'),
        cell: (r) => <Pct value={r.profitLossPct} change />,
        sortValue: (r) => r.profitLossPct?.toNumber(),
        exportValue: (r) => money(r.profitLossPct),
        exportFormat: PCT_FMT,
        align: 'end',
      },
      {
        id: 'pctOfPortfolio',
        compact: 'hide', // the last one out so a half-width window needs no sideways scroll (2026-12-08)
        header: t('col.pctOfPortfolio'),
        cell: (r) => (hideConverted ? '' : <Pct value={r.pctOfPortfolio} colored={false} />),
        sortValue: (r) => (hideConverted ? null : r.pctOfPortfolio?.toNumber()),
        exportValue: (r) => (hideConverted ? null : money(r.pctOfPortfolio)),
        exportFormat: PCT_FMT,
        align: 'end',
      },
      {
        id: 'slExpiry',
        header: t('col.slExpiry'),
        compact: 'hide',
        cell: (r) => {
          const s = sl(r);
          if (!s) return '';
          const st = orderDisplayStatus(s.nearest, r.security.currentPrice, today);
          return (
            <span className={cx('inline-flex items-center gap-1', st.expiring && 'font-medium text-amber-700')}>
              <Ltr>{s.nearest.orderExpiryDate ? formatDate(s.nearest.orderExpiryDate) : t('noExpiry')}</Ltr>
              {s.count > 1 && (
                <span className="rounded-full bg-slate-200 px-1.5 text-xs text-slate-700" title={t('slCount', { count: s.count })}>
                  {s.count}
                </span>
              )}
            </span>
          );
        },
        sortValue: (r) => sl(r)?.nearest.orderExpiryDate ?? (sl(r) ? '9999-12-31' : null),
        exportValue: (r) => {
          const s = sl(r);
          if (!s) return null;
          return s.nearest.orderExpiryDate ? { date: s.nearest.orderExpiryDate } : t('noExpiry');
        },
      },
      {
        id: 'slPrice',
        header: t('col.slPrice'),
        compact: 'hide',
        cell: (r) => {
          const s = sl(r);
          if (!s) return '';
          const st = orderDisplayStatus(s.nearest, r.security.currentPrice, today);
          return (
            <span className={cx(st.triggered && 'font-medium text-red-700')} title={st.triggered ? t('triggered') : undefined}>
              <PriceDisplay price={s.nearest.price} unit={r.security.currency} />
            </span>
          );
        },
        sortValue: (r) => {
          const p = sl(r)?.nearest.price;
          return p === null || p === undefined ? null : toMoney(p, r.security.currency).toNumber();
        },
        exportFormat: '#,##0.00####',
        align: 'end',
      },
    ];
  }, [t, data, stopLoss, hideConverted, today]);

  const totals = useMemo<TotalsRow[]>(() => {
    if (!view) return [];
    const tot = view.totals;
    const pct = tot.profitLossPct;
    const row = (key: string, label: string, currency: 'ILS' | 'USD', cost: Decimal, value: Decimal, pl: Decimal, withPct: boolean): TotalsRow => ({
      key,
      cells: {
        account: label,
        cost: <Money value={cost} currency={currency} />,
        value: <Money value={value} currency={currency} />,
        pl: <Money value={pl} currency={currency} change />,
        plPct: withPct ? <Pct value={pct} change /> : null,
      },
      exportCells: {
        account: label,
        cost: money(cost),
        value: money(value),
        pl: money(pl),
        plPct: withPct ? money(pct) : null,
      },
    });
    if (view.rateMissing) {
      // Without a rate only per-currency subtotals are meaningful.
      return [
        row('ils', t('totals.ilsHoldings'), 'ILS', tot.cost.ILS, tot.value.ILS, tot.profitLoss.ILS, false),
        row('usd', t('totals.usdHoldings'), 'USD', tot.cost.USD, tot.value.USD, tot.profitLoss.USD, false),
      ];
    }
    return [
      row('ils', t('totals.inIls'), 'ILS', tot.inIls.cost, tot.inIls.value, tot.inIls.profitLoss, true),
      row('usd', t('totals.inUsd'), 'USD', tot.inUsd.cost, tot.inUsd.value, tot.inUsd.profitLoss, true),
    ];
  }, [view, t]);

  if (!data || !view) return <p>{t('common:common.loading')}</p>;

  const tot = view.totals;
  const sellUrl = (r: HoldingRow) =>
    `/transactions/new?type=SELL&account=${r.accountId}&security=${r.securityId}&quantity=${r.quantity.toString()}`;

  return (
    <div className="flex flex-col gap-3">
      <ScreenHeader title={t('title')} />

      <StatStrip>
        <Stat label={t('strip.cashIls')}>
          <Money value={tot.cash.ILS} currency="ILS" />
        </Stat>
        <Stat label={t('strip.cashUsd')}>
          <Money value={tot.cash.USD} currency="USD" />
        </Stat>
        {!view.rateMissing && (
          <>
            <Stat label={t('strip.totalIls')} testId="portfolio-total-ils">
              <Money value={tot.inIls.portfolio} currency="ILS" className="text-base font-semibold" />
            </Stat>
            <Stat label={t('strip.totalUsd')} testId="portfolio-total-usd">
              <Money value={tot.inUsd.portfolio} currency="USD" className="text-base font-semibold" />
            </Stat>
          </>
        )}
      </StatStrip>

      {view.rateMissing && <Alert kind="warning">{t('rateMissing')}</Alert>}
      {tot.unpricedCount > 0 && <Alert kind="warning">{t('unpriced', { count: tot.unpricedCount })}</Alert>}

      <SearchBox value={search} onChange={(s) => setSaved({ search: s })} placeholder={t('searchPlaceholder')} />

      <DataTable
        screen="portfolio"
        testId="portfolio-table"
        rows={rows}
        columns={columns}
        rowKey={(r) => holdingKey(r.accountId, r.securityId)}
        defaultSort={{ id: 'value', desc: true }}
        totals={totals}
        exportName="portfolio"
        onRowDoubleClick={(r) => navigate(`/securities/${r.securityId}`)}
        rowActions={(r) => [
          // A short position is closed by a purchase and has no Stop Loss to sell it.
          ...(r.quantity.lt(0)
            ? [
                {
                  id: 'cover',
                  label: t('action.cover'),
                  icon: <Plus className="size-4 text-gain" />,
                  onSelect: () => navigate(`/transactions/new?type=BUY&account=${r.accountId}&security=${r.securityId}&quantity=${r.quantity.abs().toString()}`),
                  testId: `portfolio-cover-${r.securityId}`,
                },
              ]
            : [
                { id: 'sell', label: t('action.sell'), icon: <Minus className="size-4 text-loss" />, onSelect: () => navigate(sellUrl(r)), testId: `portfolio-sell-${r.securityId}` },
                {
                  id: 'buy',
                  label: t('action.buy'),
                  icon: <Plus className="size-4 text-gain" />,
                  onSelect: () => navigate(`/transactions/new?type=BUY&account=${r.accountId}&security=${r.securityId}`),
                  testId: `portfolio-buy-${r.securityId}`,
                },
                {
                  id: 'stopLoss',
                  label: t('action.stopLoss'),
                  icon: <ShieldAlert className="size-4" />,
                  onSelect: () => navigate(`/transactions/new?type=STOP_LOSS&account=${r.accountId}&security=${r.securityId}&quantity=${r.quantity.toString()}`),
                  testId: `portfolio-sl-${r.securityId}`,
                },
              ]),
          {
            id: 'task',
            label: t('action.task'),
            icon: <ClipboardList className="size-4" />,
            onSelect: () => navigate(`/tasks/new?security=${r.securityId}&account=${r.accountId}`),
            testId: `portfolio-task-${r.securityId}`,
          },
          { id: 'open', label: t('action.openSecurity'), icon: <ExternalLink className="size-4" />, onSelect: () => navigate(`/securities/${r.securityId}`) },
        ]}
      />

      {openOptions.length > 0 && <OptionsSection options={openOptions} />}
    </div>
  );
}

/** Open option positions of the accounts in scope (SPEC_ADDENDUM §D). */
function OptionsSection({ options }: { options: OptionPosition[] }) {
  const { t } = useTranslation('portfolio');
  const data = useAppData();
  const premiumTotal = useMemo(() => options.reduce((sum, o) => sum.plus(optionTotal(o.quantity, o.openPrice)), dec(0)), [options]);
  const columns = useMemo<Column<OptionPosition>[]>(() => {
    const ticker = (o: OptionPosition) => data?.securityMap.get(o.underlyingSecurityId)?.ticker ?? '?';
    return [
      {
        id: 'account',
        header: t('col.account'),
        cell: (o) => <AccountChip account={data?.accountMap.get(o.accountId)} />,
        sortValue: (o) => data?.accountMap.get(o.accountId)?.name,
      },
      {
        id: 'name',
        header: t('options.col.name'),
        cell: (o) => (
          <Link to={`/options/${o.id}`} className="font-medium text-petrol-700 hover:underline" data-testid={`portfolio-option-${o.id}`}>
            <Ltr>{optionDisplayName(ticker(o), o.expiryDate, o.strike, o.optionType)}</Ltr>
          </Link>
        ),
        sortValue: (o) => optionDisplayName(ticker(o), o.expiryDate, o.strike, o.optionType),
      },
      {
        id: 'side',
        header: t('options.col.side'),
        cell: (o) => t(`options.side.${o.side}`),
        sortValue: (o) => t(`options.side.${o.side}`),
      },
      { id: 'quantity', header: t('col.quantity'), cell: (o) => <Quantity value={o.quantity} />, sortValue: (o) => o.quantity, align: 'end' },
      { id: 'expiry', header: t('options.col.expiry'), cell: (o) => <Ltr>{formatDate(o.expiryDate)}</Ltr>, sortValue: (o) => o.expiryDate },
      {
        id: 'strike',
        header: t('options.col.strike'),
        cell: (o) => <PriceDisplay price={o.strike} unit="USD" />,
        sortValue: (o) => o.strike,
        exportFormat: '#,##0.00####',
        align: 'end',
      },
      {
        id: 'openPrice',
        header: t('options.col.openPrice'),
        compact: 'hide',
        cell: (o) => <PriceDisplay price={o.openPrice} unit="USD" />,
        sortValue: (o) => o.openPrice,
        exportFormat: '#,##0.00####',
        align: 'end',
      },
      {
        id: 'premium',
        header: t('options.col.premium'),
        // Signed (SPEC_ADDENDUM §D.1): quantity is negative for a written option, so its total is negative.
        cell: (o) => <Money value={optionTotal(o.quantity, o.openPrice)} currency="USD" />,
        sortValue: (o) => optionTotal(o.quantity, o.openPrice).toNumber(),
        exportFormat: MONEY_FMT,
        footer: <Money value={premiumTotal} currency="USD" />,
        exportFooter: premiumTotal.toNumber(),
        align: 'end',
      },
      { id: 'delta', header: t('options.col.delta'), cell: (o) => <Ltr>{o.delta}</Ltr>, sortValue: (o) => o.delta, align: 'end', compact: 'hide' },
      { id: 'iv', header: t('options.col.iv'), cell: (o) => <Ltr>{o.iv}</Ltr>, sortValue: (o) => o.iv, align: 'end', compact: 'hide' },
    ];
  }, [t, data, premiumTotal]);

  return (
    <section className="flex flex-col gap-2" data-testid="portfolio-options">
      <h2 className="text-base font-semibold">{t('options.title')}</h2>
      <DataTable
        screen="portfolio-options"
        rows={options}
        columns={columns}
        rowKey={(o) => o.id}
        defaultSort={{ id: 'expiry', desc: false }}
        paged={false}
        exportName="portfolio-options"
      />
    </section>
  );
}
