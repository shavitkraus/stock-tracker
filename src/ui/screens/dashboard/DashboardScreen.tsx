// Dashboard (לוח בקרה, spec §9.1). Cash and totals come from usePortfolio(), the same function My
// Portfolio uses, so both screens show identical figures for the same account filter (§20.15).
import { AlertTriangle, Banknote, BellRing, Briefcase, CircleDollarSign, Landmark, ListChecks, PieChart, ShieldAlert, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import { useMemo, type ComponentType, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { roundMoney, zeroPair, type CurrencyPair } from '../../../domain/money';
import { isTaskDue, watchAlertReached } from '../../../domain/reminders';
import type { AccountRow } from '../../../services/appData';
import { useAppData } from '../../app/env';
import { usePortfolio } from '../../app/portfolio';
import { DataTable, type Column } from '../../components/DataTable';
import { AccountChip, Money, Pct, PriceDisplay } from '../../components/display';
import { Alert, cx, Ltr } from '../../components/ui';
import { formatDate } from '../../format';
import { AllocationChart } from './AllocationChart';
import { buildAllocation } from './allocation';
import { ordersNeedingAttention } from './stopOrders';

interface CashRow {
  account: AccountRow;
  cash: CurrencyPair;
}

type Icon = ComponentType<{ className?: string }>;

/** Tile colours carry meaning: petrol = portfolio, indigo = ₪, ochre = $, green / red = gain / loss. */
const TILE = {
  hero: 'border-petrol-800 bg-linear-to-bl from-petrol-600 to-ink text-white',
  holdings: 'border-sky-200 bg-linear-to-b from-sky-50 to-sky-100',
  gain: 'border-emerald-200 bg-linear-to-b from-emerald-50 to-emerald-100',
  loss: 'border-red-200 bg-linear-to-b from-red-50 to-red-100',
  ils: 'border-indigo-200 bg-linear-to-b from-indigo-50 to-indigo-100',
  usd: 'border-amber-200 bg-linear-to-b from-amber-50 to-amber-100',
} as const;
const TILE_ICON = {
  hero: 'bg-white/15 text-white',
  holdings: 'bg-sky-700 text-white',
  gain: 'bg-emerald-700 text-white',
  loss: 'bg-red-700 text-white',
  ils: 'bg-shekel text-white',
  usd: 'bg-dollar text-white',
} as const;

/** One headline figure. All five sit in one row on a wide window (owner, 2026-12-14). */
function Tile({ tone, icon: Icon, label, to, testId, className, children }: { tone: keyof typeof TILE; icon: Icon; label: string; to?: string; testId: string; className?: string; children: ReactNode }) {
  const body = (
    <>
      <span className={cx('flex items-center gap-2 text-sm font-medium', tone === 'hero' ? 'text-white/85' : 'text-slate-700')}>
        <span className={cx('inline-flex size-7 shrink-0 items-center justify-center rounded-md', TILE_ICON[tone])}>
          <Icon className="size-4" />
        </span>
        {label}
      </span>
      <span className="tabular mt-1.5 flex flex-col">{children}</span>
    </>
  );
  const base = cx('flex min-w-0 flex-col rounded-lg border px-3 py-2.5', TILE[tone], className);
  return to ? (
    <Link to={to} className={cx(base, 'transition-shadow hover:shadow-float')} data-testid={testId}>
      {body}
    </Link>
  ) : (
    <div className={base} data-testid={testId}>
      {body}
    </div>
  );
}

const Big = ({ children }: { children: ReactNode }) => <span className="text-lg font-semibold">{children}</span>;
const Small = ({ children }: { children: ReactNode }) => <span className="text-sm">{children}</span>;

/** Accent of a panel: its top edge and icon. */
const PANEL = {
  petrol: ['border-t-petrol-500', 'bg-petrol-100 text-petrol-800'],
  indigo: ['border-t-indigo-500', 'bg-indigo-100 text-indigo-800'],
  red: ['border-t-red-500', 'bg-red-100 text-red-800'],
  amber: ['border-t-amber-500', 'bg-amber-100 text-amber-800'],
  sky: ['border-t-sky-500', 'bg-sky-100 text-sky-800'],
} as const;

/** A titled card. On a desktop it keeps the height its row gives it and scrolls inside. */
function Panel({ accent, icon: Icon, title, to, linkLabel, children }: { accent: keyof typeof PANEL; icon: Icon; title: string; to: string; linkLabel: string; children: ReactNode }) {
  const [edge, chip] = PANEL[accent];
  return (
    <section className={cx('flex min-h-0 min-w-0 flex-col rounded-lg border border-t-[3px] border-line bg-white px-4 pt-2 pb-3', edge)}>
      <div className="mb-1 flex shrink-0 items-center justify-between gap-2">
        <h2 className="flex min-w-0 items-center gap-2 text-sm font-semibold text-ink">
          <span className={cx('inline-flex size-6 shrink-0 items-center justify-center rounded-md', chip)}>
            <Icon className="size-3.5" />
          </span>
          {title}
        </h2>
        <Link to={to} className="inline-flex min-h-11 shrink-0 items-center text-sm font-medium text-petrol-700 hover:underline md:min-h-8">
          {linkLabel}
        </Link>
      </div>
      <div className="flex min-h-0 flex-1 flex-col lg:overflow-y-auto">{children}</div>
    </section>
  );
}

export function DashboardScreen() {
  const { t } = useTranslation('dashboard');
  const data = useAppData();
  const view = usePortfolio();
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
  const isLoss = rateMissing ? totals.profitLoss.ILS.lt(0) || totals.profitLoss.USD.lt(0) : totals.inIls.profitLoss.lt(0);
  const plTone = isLoss ? 'loss' : 'gain';

  return (
    // On a desktop the screen fills the window: the two panel rows share what the tiles leave, down
    // to a minimum height (then the page scrolls). Flex bases are 0px, not 0%, so the panels'
    // content never stretches the rows.
    <div className="flex flex-col gap-3 lg:flex-1" data-testid="dashboard">
      <h1 className="text-lg leading-tight font-semibold text-ink">{t('title')}</h1>

      {rateMissing && <Alert kind="warning">{t('notice.noRate')}</Alert>}
      {totals.unpricedCount > 0 && (
        <Alert kind="warning">
          <Link to="/prices" className="underline">
            {t('notice.unpriced', { count: totals.unpricedCount })}
          </Link>
        </Alert>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-6 xl:grid-cols-5" data-testid="dashboard-tiles">
        <Tile tone="hero" icon={Wallet} label={t('card.portfolio')} to="/portfolio" testId="card-portfolio" className="col-span-2 xl:col-span-1">
          {rateMissing ? (
            <Small>{t('card.needsRate')}</Small>
          ) : (
            <>
              <Big>
                <Money value={totals.inIls.portfolio} currency="ILS" className="text-white!" />
              </Big>
              <Small>
                <Money value={totals.inUsd.portfolio} currency="USD" className="text-white/90!" />
              </Small>
            </>
          )}
        </Tile>

        <Tile tone={plTone} icon={plTone === 'loss' ? TrendingDown : TrendingUp} label={t('card.profitLoss')} testId="card-pl" className="col-span-2 xl:col-span-1">
          {rateMissing ? (
            <>
              <Small>
                {t('card.inIlsSecurities')}: <Money value={totals.profitLoss.ILS} currency="ILS" change />
              </Small>
              <Small>
                {t('card.inUsdSecurities')}: <Money value={totals.profitLoss.USD} currency="USD" change />
              </Small>
            </>
          ) : (
            <>
              <Big>
                <Money value={totals.inIls.profitLoss} currency="ILS" change />
              </Big>
              <span className="flex flex-wrap gap-x-3 text-sm">
                <Money value={totals.inUsd.profitLoss} currency="USD" change />
                {totals.profitLossPct !== null && <Pct value={totals.profitLossPct} change />}
              </span>
            </>
          )}
        </Tile>

        <Tile tone="holdings" icon={Briefcase} label={t('card.holdings')} to="/portfolio" testId="card-holdings" className="col-span-2 xl:col-span-1">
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
        </Tile>

        <Tile tone="ils" icon={Banknote} label={t('card.cashIls')} testId="card-cash-ils" className="md:col-span-3 xl:col-span-1">
          <Big>
            <Money value={totals.cash.ILS} currency="ILS" />
          </Big>
        </Tile>

        <Tile tone="usd" icon={CircleDollarSign} label={t('card.cashUsd')} testId="card-cash-usd" className="md:col-span-3 xl:col-span-1">
          <Big>
            <Money value={totals.cash.USD} currency="USD" />
          </Big>
        </Tile>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:min-h-[12.5rem] lg:flex-[5_1_0px] lg:grid-cols-2 lg:grid-rows-[minmax(0,1fr)]">
        <Panel accent="petrol" icon={PieChart} title={t('allocation.title')} to="/portfolio" linkLabel={t('allocation.open')}>
          {allocation === null ? (
            <p className="text-sm text-slate-500">{t('card.needsRate')}</p>
          ) : allocation.slices.length === 0 ? (
            <p className="text-sm text-slate-500">{t('allocation.empty')}</p>
          ) : (
            <AllocationChart allocation={allocation} />
          )}
        </Panel>

        <Panel accent="indigo" icon={Landmark} title={t('cash.title')} to="/accounts" linkLabel={t('cash.open')}>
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
        </Panel>
      </div>

      <div className="grid grid-cols-1 gap-3 lg:min-h-[7rem] lg:flex-[2_1_0px] lg:grid-cols-3 lg:grid-rows-[minmax(0,1fr)]">
        <Panel accent="red" icon={ShieldAlert} title={t('orders.title')} to="/stop-loss" linkLabel={t('orders.open')}>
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
        </Panel>

        <Panel accent="amber" icon={ListChecks} title={t('tasks.title')} to="/tasks" linkLabel={t('tasks.open')}>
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
        </Panel>

        <Panel accent="sky" icon={BellRing} title={t('watchlist.title')} to="/watchlist" linkLabel={t('watchlist.open')}>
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
        </Panel>
      </div>
    </div>
  );
}
