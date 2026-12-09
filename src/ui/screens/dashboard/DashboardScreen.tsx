// Dashboard (לוח בקרה, spec §9.1). Cash and totals come from usePortfolio(), the same function My
// Portfolio uses, so both screens show identical figures for the same account filter (§20.15).
import { AlertTriangle, ChevronLeft, ChevronRight } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { roundMoney, zeroPair, type CurrencyPair } from '../../../domain/money';
import { isTaskDue, watchAlertReached } from '../../../domain/reminders';
import type { AccountRow } from '../../../services/appData';
import { useAppData } from '../../app/env';
import { usePortfolio } from '../../app/portfolio';
import { useUi } from '../../app/uiStore';
import { DataTable, type Column } from '../../components/DataTable';
import { AccountChip, Money, Pct, PriceDisplay, Stat, StatStrip } from '../../components/display';
import { AccountSelect } from '../../components/filters';
import { Alert, Card, cx, Ltr, ScreenHeader } from '../../components/ui';
import { formatDate, formatRate } from '../../format';
import { AllocationChart } from './AllocationChart';
import { buildAllocation } from './allocation';
import { ordersNeedingAttention } from './stopOrders';

interface CashRow {
  account: AccountRow;
  cash: CurrencyPair;
}

/** The one bold element: the portfolio's total in large tabular figures, ₪ and $ with the rate between them. */
function HeroLedger({ view, children }: { view: NonNullable<ReturnType<typeof usePortfolio>>; children: ReactNode }) {
  const { t } = useTranslation('dashboard');
  const { i18n } = useTranslation();
  const Arrow = i18n.dir() === 'rtl' ? ChevronLeft : ChevronRight;
  const { totals, rateMissing, rate } = view;
  return (
    <section className="flex flex-col gap-2 border-b border-line pb-4" data-testid="card-portfolio" aria-labelledby="hero-title">
      <div className="flex items-center justify-between gap-2">
        <h2 id="hero-title" className="text-sm font-medium text-slate-600">
          {t('card.portfolio')}
        </h2>
        <Link to="/portfolio" className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-petrol-700 hover:underline md:min-h-9">
          {t('allocation.open')}
          <Arrow className="size-4" aria-hidden="true" />
        </Link>
      </div>
      {rateMissing ? (
        <p className="text-base text-slate-600">{t('card.needsRate')}</p>
      ) : (
        <div className="tabular flex flex-col gap-x-6 gap-y-1 sm:flex-row sm:flex-wrap sm:items-baseline">
          <span className="text-2xl leading-tight font-semibold tracking-tight lg:text-3xl">
            <Money value={totals.inIls.portfolio} currency="ILS" />
          </span>
          {rate && (
            <span className="order-last text-xs text-slate-500 sm:order-none">
              <Ltr>{t('common:rate.value', { rate: formatRate(rate.rate) })}</Ltr>
            </span>
          )}
          <span className="text-2xl leading-tight font-semibold tracking-tight lg:text-3xl">
            <Money value={totals.inUsd.portfolio} currency="USD" />
          </span>
        </div>
      )}
      {children}
    </section>
  );
}

const Big = ({ children }: { children: ReactNode }) => <div className="text-lg font-semibold text-ink">{children}</div>;
const Small = ({ children }: { children: ReactNode }) => <div className="text-sm text-slate-600">{children}</div>;

function SectionTitle({ children, to, linkLabel }: { children: ReactNode; to?: string; linkLabel?: string }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <h2 className="text-base font-semibold text-ink">{children}</h2>
      {to && linkLabel && (
        <Link to={to} className="inline-flex min-h-11 items-center text-sm font-medium text-petrol-700 hover:underline md:min-h-9">
          {linkLabel}
        </Link>
      )}
    </div>
  );
}

export function DashboardScreen() {
  const { t } = useTranslation('dashboard');
  const data = useAppData();
  const view = usePortfolio();
  const accountFilter = useUi((s) => s.accountFilter);
  const setAccountFilter = useUi((s) => s.setAccountFilter);
  const today = nowInJerusalem().date;

  const allocation = useMemo(() => (view ? buildAllocation(view.rows, view.rate?.rate ?? null) : null), [view]);

  const cashRows = useMemo<CashRow[]>(
    () =>
      data && view
        ? data.accounts.filter((a) => view.scope.has(a.id)).map((a) => ({ account: a, cash: data.cash.get(a.id) ?? zeroPair() }))
        : [],
    [data, view],
  );

  const orders = useMemo(
    () => (data && view ? ordersNeedingAttention(data.transactions, data.securityMap, view.scope, today) : []),
    [data, view, today],
  );

  // Tasks due (today or earlier) of the accounts in scope; tasks without an account always show.
  const dueTasks = useMemo(
    () => (data && view ? data.tasks.filter((k) => isTaskDue(k, today) && (k.accountId === null || view.scope.has(k.accountId))) : []),
    [data, view, today],
  );

  const reachedAlerts = useMemo(() => {
    if (!data) return [];
    return data.watchlist.flatMap((item) => {
      const security = data.securityMap.get(item.securityId);
      return security && watchAlertReached(item, security.currentPrice) ? [{ item, security }] : [];
    });
  }, [data]);

  const cashColumns = useMemo<Column<CashRow>[]>(
    () => [
      {
        id: 'account',
        header: t('cash.account'),
        cell: (r) => <AccountChip account={r.account} />,
        sortValue: (r) => r.account.name,
      },
      {
        id: 'ils',
        header: t('cash.ils'),
        cell: (r) => <Money value={r.cash.ILS} currency="ILS" />,
        sortValue: (r) => r.cash.ILS.toNumber(),
        exportValue: (r) => roundMoney(r.cash.ILS).toNumber(),
        exportFormat: '#,##0.00',
        align: 'end',
      },
      {
        id: 'usd',
        header: t('cash.usd'),
        cell: (r) => <Money value={r.cash.USD} currency="USD" />,
        sortValue: (r) => r.cash.USD.toNumber(),
        exportValue: (r) => roundMoney(r.cash.USD).toNumber(),
        exportFormat: '#,##0.00',
        align: 'end',
      },
    ],
    [t],
  );

  if (!data || !view) return <p>{t('common:common.loading')}</p>;

  const { totals, rateMissing } = view;
  const showCashTotal = cashRows.length > 1;

  return (
    <div className="flex flex-col gap-4" data-testid="dashboard">
      <ScreenHeader title={t('title')}>
        <AccountSelect accounts={data.accounts} value={accountFilter} onChange={setAccountFilter} className="w-56 max-w-full" />
      </ScreenHeader>

      {rateMissing && <Alert kind="warning">{t('notice.noRate')}</Alert>}
      {totals.unpricedCount > 0 && (
        <Alert kind="warning">
          <Link to="/prices" className="underline">
            {t('notice.unpriced', { count: totals.unpricedCount })}
          </Link>
        </Alert>
      )}

      <HeroLedger view={view}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm" data-testid="card-pl">
          <span className="text-slate-600">{t('card.profitLoss')}:</span>
          {rateMissing ? (
            <>
              <span>
                {t('card.inIlsSecurities')}: <Money value={totals.profitLoss.ILS} currency="ILS" change />
              </span>
              <span>
                {t('card.inUsdSecurities')}: <Money value={totals.profitLoss.USD} currency="USD" change />
              </span>
            </>
          ) : (
            <>
              <span className="font-medium">
                <Money value={totals.inIls.profitLoss} currency="ILS" change />
              </span>
              {totals.profitLossPct !== null && (
                <span className="font-medium">
                  <Pct value={totals.profitLossPct} change />
                </span>
              )}
              <Money value={totals.inUsd.profitLoss} currency="USD" change />
            </>
          )}
        </div>
      </HeroLedger>

      <StatStrip>
        <Stat label={t('card.holdings')} to="/portfolio" testId="card-holdings">
          {rateMissing ? (
            <>
              <Small>
                {t('card.inIlsSecurities')}: <Money value={totals.value.ILS} currency="ILS" />
              </Small>
              <Small>
                {t('card.inUsdSecurities')}: <Money value={totals.value.USD} currency="USD" />
              </Small>
            </>
          ) : (
            <>
              <Big>
                <Money value={totals.inIls.value} currency="ILS" />
              </Big>
              <Small>
                <Money value={totals.inUsd.value} currency="USD" />
              </Small>
            </>
          )}
        </Stat>

        <Stat label={t('card.cashIls')} testId="card-cash-ils">
          <Big>
            <Money value={totals.cash.ILS} currency="ILS" />
          </Big>
        </Stat>

        <Stat label={t('card.cashUsd')} testId="card-cash-usd">
          <Big>
            <Money value={totals.cash.USD} currency="USD" />
          </Big>
        </Stat>
      </StatStrip>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <SectionTitle to="/portfolio" linkLabel={t('allocation.open')}>
            {t('allocation.title')}
          </SectionTitle>
          {allocation === null ? (
            <p className="text-sm text-slate-500">{t('card.needsRate')}</p>
          ) : allocation.slices.length === 0 ? (
            <p className="text-sm text-slate-500">{t('allocation.empty')}</p>
          ) : (
            <AllocationChart allocation={allocation} />
          )}
        </Card>

        <Card>
          <SectionTitle to="/accounts" linkLabel={t('cash.open')}>
            {t('cash.title')}
          </SectionTitle>
          <DataTable
            screen="dashboard-cash"
            columnChooser={false}
            testId="dashboard-cash"
            rows={cashRows}
            columns={cashColumns}
            rowKey={(r) => r.account.id}
            defaultSort={{ id: 'account', desc: false }}
            rowClassName={(r) => (r.account.isActive ? undefined : 'text-slate-500')}
            paged={false}
            exportName="dashboard-cash"
            totals={
              showCashTotal
                ? [
                    {
                      key: 'total',
                      cells: {
                        account: t('common:table.total'),
                        ils: <Money value={totals.cash.ILS} currency="ILS" />,
                        usd: <Money value={totals.cash.USD} currency="USD" />,
                      },
                      exportCells: { account: t('common:table.total'), ils: roundMoney(totals.cash.ILS).toNumber(), usd: roundMoney(totals.cash.USD).toNumber() },
                    },
                  ]
                : undefined
            }
          />
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <SectionTitle to="/stop-loss" linkLabel={t('orders.open')}>
            {t('orders.title')}
          </SectionTitle>
          {orders.length === 0 ? (
            <p className="text-sm text-slate-500">{t('orders.empty')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-slate-100" data-testid="dashboard-orders">
              {orders.map(({ order, security, expiring, triggered }) => (
                <li key={order.id}>
                  <Link
                    to={`/transactions/${order.id}`}
                    className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 rounded px-1 py-2 text-sm hover:bg-slate-50', expiring && 'text-red-700')}
                  >
                    <span className="font-semibold">
                      <Ltr>{security.ticker}</Ltr>
                    </span>
                    <AccountChip account={data.accountMap.get(order.accountId)} />
                    <span>
                      {t('orders.stop')}: <PriceDisplay price={order.price} unit={security.currency} />
                    </span>
                    {order.orderExpiryDate && (
                      <span>
                        {t('orders.expiry')}: <Ltr>{formatDate(order.orderExpiryDate)}</Ltr>
                      </span>
                    )}
                    <span className="ms-auto flex gap-1">
                      {triggered && (
                        <span className="inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 text-xs font-medium text-amber-900">
                          <AlertTriangle className="size-3" aria-hidden="true" />
                          {t('orders.triggered')}
                        </span>
                      )}
                      {expiring && <span className="rounded bg-red-100 px-1.5 text-xs font-medium text-red-800">{t('orders.expiring')}</span>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <SectionTitle to="/tasks" linkLabel={t('tasks.open')}>
            {t('tasks.title')}
          </SectionTitle>
          {dueTasks.length === 0 ? (
            <p className="text-sm text-slate-500">{t('tasks.empty')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-slate-100" data-testid="dashboard-tasks">
              {dueTasks.map((task) => (
                <li key={task.id}>
                  <Link
                    to={`/tasks/${task.id}`}
                    className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 rounded px-1 py-2 text-sm hover:bg-slate-50', task.dueDate < today && 'text-red-700')}
                  >
                    <span className="font-semibold">
                      <Ltr>{data.securityMap.get(task.securityId)?.ticker ?? '?'}</Ltr>
                    </span>
                    <Ltr className="text-xs">{formatDate(task.dueDate)}</Ltr>
                    {task.accountId !== null && <AccountChip account={data.accountMap.get(task.accountId)} />}
                    <span className="basis-full truncate text-slate-700">{task.description}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <SectionTitle to="/watchlist" linkLabel={t('watchlist.open')}>
            {t('watchlist.title')}
          </SectionTitle>
          {reachedAlerts.length === 0 ? (
            <p className="text-sm text-slate-500">{t('watchlist.empty')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-slate-100" data-testid="dashboard-watchlist">
              {reachedAlerts.map(({ item, security }) => (
                <li key={item.id}>
                  <Link to={`/watchlist/${item.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded px-1 py-2 text-sm hover:bg-slate-50">
                    <span className="font-semibold">
                      <Ltr>{security.ticker}</Ltr>
                    </span>
                    <span>
                      {t(`watchlist.direction.${item.alertDirection ?? 'ABOVE'}`)} <PriceDisplay price={item.alertPrice} unit={security.currency} />
                    </span>
                    <span className="text-slate-600">
                      {t('watchlist.current')}: <PriceDisplay price={security.currentPrice} unit={security.currency} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
