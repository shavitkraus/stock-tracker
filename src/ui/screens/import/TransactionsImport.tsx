// Transactions file import (spec §12.2 as amended by SPEC_ADDENDUM §C): file → preview with every
// input the file cannot answer → reconciliation → Import → summary.
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isValidDate } from '../../../domain/dates';
import { commitTransactionsPlan, type TransactionsCommitResult } from '../../../services/import/commit';
import {
  CLASSIFY_TYPES,
  parseTransactionsFile,
  planTransactions,
  type ClassifyType,
  type CommissionFix,
  type IncompleteHistory,
  type ParsedTxFile,
  type TxChoices,
  type TxPlan,
  type TxPlanRow,
} from '../../../services/import/transactionsCsv';
import { useAppData, useWrite } from '../../app/env';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { DateTimeCell, Money, PriceDisplay, Quantity } from '../../components/display';
import { Alert, Button, Card, Checkbox, Field, Input, Ltr, Select } from '../../components/ui';
import { describeError } from '../../errors';
import { formatAmount, formatDate, formatPrice, formatQuantity, parseNumberInput } from '../../format';
import { Counts, FilePicker, NoteList, NS, StatusBadge } from './shared';

type Raw = Record<string, string>;

export function TransactionsImport() {
  const { t } = useTranslation(NS);
  const data = useAppData()!;
  const confirm = useConfirm();
  const { run, error, busy } = useWrite();

  const [parsed, setParsed] = useState<ParsedTxFile | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [choices, setChoices] = useState<TxChoices>({});
  const [openingRaw, setOpeningRaw] = useState<Record<string, Raw>>({});
  const [balanceRaw, setBalanceRaw] = useState<Record<number, Raw>>({});
  const [bulkExpiry, setBulkExpiry] = useState('');
  const [filter, setFilter] = useState<'all' | 'attention'>('all');
  const [result, setResult] = useState<TransactionsCommitResult | null>(null);

  const plan = useMemo<TxPlan | null>(() => (parsed ? planTransactions(parsed, data, { ...choices, assumeShort: true }) : null), [parsed, data, choices]);

  async function onFile(file: { name: string; text: string }) {
    setReadError(null);
    setResult(null);
    setChoices({});
    setOpeningRaw({});
    setBalanceRaw({});
    try {
      setParsed(await parseTransactionsFile(file.text, file.name));
    } catch (err) {
      setParsed(null);
      setReadError(t('file.readFailed', { message: err instanceof Error ? err.message : String(err) }));
    }
  }

  /** Sets or clears one entry of a per-row / per-key choice map. */
  function choose<K extends keyof TxChoices>(key: K, id: string | number, value: NonNullable<TxChoices[K]>[keyof NonNullable<TxChoices[K]>] | undefined) {
    setChoices((prev) => {
      const map = { ...((prev[key] as Record<string | number, unknown> | undefined) ?? {}) };
      if (value === undefined) delete map[id];
      else map[id] = value;
      return { ...prev, [key]: map };
    });
  }

  const suggested = (item: IncompleteHistory): Raw => ({ date: item.suggestedDate, quantity: String(item.shortfall), price: item.suggestedPrice ? String(item.suggestedPrice) : '' });
  function setOpening(item: IncompleteHistory, patch: Raw) {
    const current = { ...suggested(item), ...openingRaw[item.key], ...patch };
    setOpeningRaw((prev) => ({ ...prev, [item.key]: current }));
    const quantity = parseNumberInput(current.quantity!);
    const price = parseNumberInput(current.price!);
    const valid = isValidDate(current.date!) && typeof quantity === 'number' && typeof price === 'number';
    // Quantity 0 is reported as not valid; leaving the choice out would fall back to the suggestion.
    choose('opening', item.key, valid ? { date: current.date!, quantity, price } : { date: current.date!, quantity: 0, price: 0 });
  }

  function setBalance(row: TxPlanRow, patch: Raw) {
    const current = { ils: '', usd: '', ...balanceRaw[row.index], ...patch };
    setBalanceRaw((prev) => ({ ...prev, [row.index]: current }));
    const ils = parseNumberInput(current.ils!);
    const usd = parseNumberInput(current.usd!);
    choose('balances', row.index, typeof ils === 'number' && typeof usd === 'number' ? { ils, usd } : undefined);
  }

  async function doImport() {
    if (!plan?.ready) return;
    if (!(await confirm({ message: t('confirmImport', { count: plan.recon.toImport }) }))) return;
    const r = await run((env) => commitTransactionsPlan(env, plan));
    if (r) {
      setResult(r);
      setParsed(null);
    }
  }

  const tickerOf = (id: number | null) => (id === null ? '' : data.securityMap.get(id)?.ticker ?? `#${id}`);

  const inputCell = (r: TxPlanRow) => {
    const classify = r.needs.includes('classification') || choices.classification?.[r.index] !== undefined;
    if (classify) {
      return (
        <Select
          className="min-w-36"
          aria-label={t('need.classification')}
          value={choices.classification?.[r.index] ?? ''}
          data-testid={`tx-row-classify-${r.index}`}
          onChange={(e) => choose('classification', r.index, (e.target.value || undefined) as ClassifyType | 'SKIP' | undefined)}
        >
          <option value="">{t('tx.classify')}</option>
          {CLASSIFY_TYPES.map((x) => (
            <option key={x} value={x}>
              {t(`common:txType.${x}`)}
            </option>
          ))}
          <option value="SKIP">{t('tx.skip')}</option>
        </Select>
      );
    }
    if (r.fileType === 'ACCOUNT_RESET' && r.status !== 'error' && r.status !== 'duplicate') {
      const raw = balanceRaw[r.index] ?? {};
      const skipped = choices.balances?.[r.index] === 'SKIP';
      return (
        <div className="flex min-w-64 flex-wrap items-center gap-1">
          <Input className="w-24" inputMode="decimal" aria-label={t('tx.ils')} placeholder={t('tx.ils')} disabled={skipped} value={raw.ils ?? ''} onChange={(e) => setBalance(r, { ils: e.target.value })} data-testid={`tx-row-ils-${r.index}`} />
          <Input className="w-24" inputMode="decimal" aria-label={t('tx.usd')} placeholder={t('tx.usd')} disabled={skipped} value={raw.usd ?? ''} onChange={(e) => setBalance(r, { usd: e.target.value })} data-testid={`tx-row-usd-${r.index}`} />
          <Checkbox
            label={t('tx.skip')}
            checked={skipped}
            onChange={(e) => (e.target.checked ? choose('balances', r.index, 'SKIP') : setBalance(r, {}))}
          />
        </div>
      );
    }
    if (r.fileType === 'STOP_LOSS' && r.expiry && r.status !== 'error' && r.status !== 'duplicate') {
      // A prefilled expiry already in the past is not shown as a value: the owner must set one.
      const pastPrefill = Boolean(r.expiryPrefilled && r.needs.includes('expiry'));
      return (
        <div className="flex flex-col gap-1">
          <Input
            type="date"
            className={r.expiryPrefilled && !pastPrefill ? 'w-40 border-amber-400 bg-amber-50' : 'w-40'}
            aria-label={t('need.expiry')}
            value={choices.expiry?.[r.index] ?? (pastPrefill ? '' : r.expiry)}
            onChange={(e) => choose('expiry', r.index, e.target.value || undefined)}
            data-testid={`tx-row-expiry-${r.index}`}
          />
          {r.expiryPrefilled && (
            <span className={pastPrefill ? 'text-xs text-amber-800' : 'text-xs text-slate-600'} data-testid={`tx-row-expiry-prefilled-${r.index}`}>
              {pastPrefill ? t('tx.expiryPastPrefill', { date: formatDate(r.expiry) }) : t('tx.expiryPrefilled')}
            </span>
          )}
        </div>
      );
    }
    if (r.negativeCommission) {
      return (
        <Select
          className="min-w-44"
          aria-label={t('tx.negativeCommission')}
          value={choices.commissionFix?.[r.index] ?? ''}
          data-testid={`tx-row-commission-fix-${r.index}`}
          onChange={(e) => choose('commissionFix', r.index, (e.target.value || undefined) as CommissionFix | undefined)}
        >
          <option value="">{t('tx.classify')}</option>
          <option value="ADJUST_PRICE">{t('tx.adjustPrice', { price: formatPrice(r.adjustedPrice ?? 0, 6) })}</option>
          <option value="SKIP">{t('tx.skip')}</option>
        </Select>
      );
    }
    if (r.commissionFlag) {
      return (
        <Checkbox
          label={t('tx.commissionOk')}
          checked={Boolean(choices.commissionOk?.[r.index])}
          onChange={(e) => choose('commissionOk', r.index, e.target.checked || undefined)}
          data-testid={`tx-row-commission-${r.index}`}
        />
      );
    }
    return null;
  };

  const columns: Column<TxPlanRow>[] = [
    {
      id: 'include',
      header: t('col.include'),
      cell: (r) =>
        r.selectable ? (
          <input
            type="checkbox"
            className="size-5 accent-petrol"
            aria-label={`${t('col.include')} ${r.line}`}
            checked={r.selected}
            onChange={(e) => choose('include', r.index, e.target.checked)}
            data-testid={`tx-row-include-${r.index}`}
          />
        ) : null,
    },
    { id: 'line', header: t('col.line'), cell: (r) => <Ltr>{r.line}</Ltr>, sortValue: (r) => r.line },
    {
      // Date and time on two lines.
      id: 'date',
      header: `${t('col.date')} / ${t('col.time')}`,
      cell: (r) =>
        r.tx ? (
          <DateTimeCell date={r.tx.tradeDate} time={r.file.time} />
        ) : (
          <span className="inline-flex flex-col leading-tight">
            <Ltr>{r.file.date}</Ltr>
            {r.file.time && <Ltr className="text-xs text-slate-500">{r.file.time}</Ltr>}
          </span>
        ),
      sortValue: (r) => r.seq,
    },
    { id: 'time', header: t('col.time'), cell: () => null, exportOnly: true },
    { id: 'account', header: t('col.account'), cell: (r) => r.accountName, sortValue: (r) => r.accountName },
    {
      id: 'action',
      header: t('col.action'),
      cell: (r) => (
        <span>
          {r.file.action}
          {r.tx && r.fileType !== r.tx.type && <span className="text-petrol-800"> → {t(`common:txType.${r.tx.type}`)}</span>}
        </span>
      ),
      sortValue: (r) => r.file.action,
    },
    { id: 'status', header: t('col.status'), cell: (r) => <StatusBadge status={r.status} />, sortValue: (r) => t(`status.${r.status}`) },
    { id: 'ticker', header: t('col.ticker'), cell: (r) => <Ltr className="font-medium">{r.file.ticker}</Ltr>, sortValue: (r) => r.file.ticker },
    {
      id: 'quantity',
      header: t('col.quantity'),
      align: 'end',
      cell: (r) => (r.tx?.quantity != null ? <Quantity value={r.tx.quantity} /> : r.tx ? null : <Ltr>{r.file.quantity}</Ltr>),
    },
    {
      id: 'price',
      header: t('col.price'),
      align: 'end',
      cell: (r) => {
        const s = r.securityId !== null ? data.securityMap.get(r.securityId) : undefined;
        return r.tx?.price != null && s ? <PriceDisplay price={r.tx.price} unit={s.currency} /> : r.tx ? null : <Ltr>{r.file.price}</Ltr>;
      },
    },
    {
      id: 'amount',
      header: t('col.amount'),
      align: 'end',
      cell: (r) => (r.tx?.amount != null ? <Money value={r.tx.amount} currency={r.tx.currency} /> : <Ltr>{r.file.amount}</Ltr>),
    },
    {
      id: 'commission',
      header: t('col.commission'),
      align: 'end',
      cell: (r) =>
        r.derivedCommission !== null ? (
          <span className={r.commissionFlag ? 'font-semibold text-amber-800' : undefined} title={r.commissionFlag ? t('tx.commissionHint', { value: r.derivedCommission }) : undefined}>
            <Money value={r.derivedCommission} currency={r.securityId !== null && data.securityMap.get(r.securityId)?.currency === 'USD' ? 'USD' : 'ILS'} />
          </span>
        ) : null,
    },
    { id: 'input', header: t('col.input'), cell: inputCell },
    {
      id: 'details',
      header: t('col.details'),
      cell: (r) => (
        <div className="flex min-w-56 flex-col gap-1 whitespace-normal">
          {r.reason && <NoteList tone={r.status === 'error' ? 'red' : 'slate'} items={[t(`reason.${r.reason}`)]} />}
          <NoteList tone="amber" items={r.needs.map((n) => t(`need.${n}`))} />
          {r.commissionFlag && !r.negativeCommission && <NoteList tone="amber" items={[t('tx.commissionHint', { value: r.derivedCommission })]} />}
          {r.negativeCommission && (
            <NoteList
              tone={choices.commissionFix?.[r.index] ? 'slate' : 'amber'}
              items={[
                t('tx.negativeCommissionHint', { value: r.derivedCommission }),
                ...(choices.commissionFix?.[r.index] === 'ADJUST_PRICE' && r.tx
                  ? [
                      t('tx.adjustedEffect', {
                        from: formatPrice(r.filePrice ?? 0, 6),
                        to: formatPrice(r.adjustedPrice ?? 0, 6),
                        amount: formatAmount(r.fileAmount ?? 0),
                      }),
                    ]
                  : []),
              ]}
            />
          )}
          <NoteList items={r.warnings.filter((w) => w !== 'probableDuplicate').map((w) => t(`warning.${w}`))} />
          {r.orderOutcome && r.status === 'ready' && (
            <NoteList
              items={[
                r.orderOutcome === 'CANCELLED'
                  ? t('tx.orderCancelled')
                  : r.orderOutcome === 'REDUCED'
                    ? t('tx.orderReduced', { qty: formatQuantity(r.orderFinalQuantity ?? 0) })
                    : t('tx.orderActive'),
              ]}
            />
          )}
        </div>
      ),
    },
  ];

  const shown = plan
    ? filter === 'all'
      ? plan.rows
      : plan.rows.filter((r) => r.status !== 'ready' || r.needs.length > 0 || r.commissionFlag || r.warnings.length > 0)
    : [];
  const stopRows = plan ? plan.rows.filter((r) => r.fileType === 'STOP_LOSS' && r.expiry) : [];

  return (
    <div className="flex flex-col gap-4">
      {result ? (
        <Card className="flex flex-col gap-3">
          <Alert kind="success">{t('tx.summary', { imported: result.imported, openings: result.openings, skipped: result.skipped })}</Alert>
          {(result.cancelledOrderIds.length > 0 || result.reducedOrders.length > 0) && (
            <Alert kind="info">
              {t('tx.summaryOrders', { cancelled: result.cancelledOrderIds.length, reduced: result.reducedOrders.length, existing: result.changedExistingOrders })}
            </Alert>
          )}
          <Button className="w-fit" onClick={() => setResult(null)} data-testid="tx-import-again">
            {t('action.newImport')}
          </Button>
        </Card>
      ) : (
        <Card className="flex flex-col gap-3">
          <FilePicker testId="tx-file" onFile={(f) => void onFile(f)} />
          {parsed && <div className="text-sm text-slate-600">{t('file.chosen', { name: parsed.fileName })}</div>}
          {readError && <Alert>{readError}</Alert>}
          <p className="text-sm text-slate-600">{t('nothingWritten')}</p>
        </Card>
      )}

      {plan && (
        <>
          {plan.missingColumns.length > 0 && <Alert>{t('file.missingColumns', { columns: plan.missingColumns.join(', ') })}</Alert>}

          {plan.newAccounts.length > 0 && (
            <Card className="flex flex-col gap-1">
              <h2 className="text-base font-semibold">{t('tx.accounts')}</h2>
              {plan.newAccounts.map((a) => (
                <Checkbox
                  key={a.name}
                  label={t('tx.createAccount', { name: a.name })}
                  checked={a.create}
                  onChange={(e) => choose('createAccount', a.name, e.target.checked)}
                  data-testid="tx-create-account"
                />
              ))}
            </Card>
          )}

          {plan.ambiguousTickers.length > 0 && (
            <Card className="flex flex-col gap-2">
              <h2 className="text-base font-semibold">{t('tx.ambiguous')}</h2>
              <div className="flex flex-wrap gap-3">
                {plan.ambiguousTickers.map((a) => (
                  <Field key={a.ticker} label={<Ltr>{a.ticker}</Ltr>}>
                    {(p) => (
                      <Select {...p} value={a.chosen ?? ''} onChange={(e) => choose('security', a.ticker, e.target.value ? Number(e.target.value) : undefined)}>
                        <option value="">{t('sec.chooseExchange')}</option>
                        {a.securityIds.map((id) => {
                          const s = data.securityMap.get(id)!;
                          return (
                            <option key={id} value={id}>
                              {`${s.ticker} — ${t(`common:exchange.${s.exchange}`)}`}
                            </option>
                          );
                        })}
                      </Select>
                    )}
                  </Field>
                ))}
              </div>
            </Card>
          )}

          {plan.incomplete.length > 0 && (
            <Card className="flex flex-col gap-3" >
              <h2 className="text-base font-semibold">{t('tx.incomplete')}</h2>
              <p className="text-sm text-slate-600">{t('tx.incompleteHint')}</p>
              {plan.incomplete.map((item) => {
                const raw = { ...suggested(item), ...openingRaw[item.key] };
                const skipped = item.choice === 'SKIP';
                const short = item.choice === 'SHORT';
                // Opening price is entered and stored in the security's quote unit (agorot for ILA).
                const agorot = data.securityMap.get(item.securityId)?.currency === 'ILA';
                return (
                  <div key={item.key} className="flex flex-col gap-2 border-t border-slate-100 pt-2" data-testid={`tx-opening-${tickerOf(item.securityId)}`}>
                    <div className="flex flex-wrap items-baseline gap-x-3 text-sm">
                      <Ltr className="font-semibold">{tickerOf(item.securityId)}</Ltr>
                      <span>{item.accountName}</span>
                      <span className="text-amber-800">{t('tx.shortfall', { qty: formatQuantity(item.shortfall) })}</span>
                    </div>
                    <div className="flex flex-wrap items-end gap-2">
                      <Checkbox
                        label={t('tx.markShort')}
                        checked={short}
                        onChange={(e) => (e.target.checked ? choose('opening', item.key, 'SHORT') : setOpening(item, {}))}
                        data-testid="tx-opening-short"
                      />
                      <Field label={t('tx.openingDate')}>
                        {(p) => <Input {...p} type="date" className="w-40" disabled={skipped || short} value={raw.date} onChange={(e) => setOpening(item, { date: e.target.value })} data-testid="tx-opening-date" />}
                      </Field>
                      <Field label={t('tx.openingQuantity')}>
                        {(p) => <Input {...p} inputMode="decimal" className="w-28" disabled={skipped || short} value={raw.quantity} onChange={(e) => setOpening(item, { quantity: e.target.value })} data-testid="tx-opening-quantity" />}
                      </Field>
                      <Field
                        label={agorot ? t('tx.openingPriceAgorot') : t('tx.openingPrice')}
                        hint={agorot ? t('tx.openingPriceAgorotHint') : undefined}
                      >
                        {(p) => <Input {...p} inputMode="decimal" className="w-28" disabled={skipped || short} value={raw.price} onChange={(e) => setOpening(item, { price: e.target.value })} data-testid="tx-opening-price" />}
                      </Field>
                      <Checkbox
                        label={t('tx.skipSecurity')}
                        checked={skipped}
                        onChange={(e) => choose('opening', item.key, e.target.checked ? 'SKIP' : 'SHORT')}
                        data-testid="tx-opening-skip"
                      />
                    </div>
                    {item.problem && <NoteList tone="red" items={[t(`tx.problem.${item.problem}`, { date: formatDate(item.firstDate) })]} />}
                  </div>
                );
              })}
            </Card>
          )}

          {stopRows.length > 0 && (
            <Card className="flex flex-col gap-2">
              <div className="flex flex-wrap items-end gap-2">
                <Field label={t('tx.expiryAll')}>
                  {(p) => <Input {...p} type="date" className="w-40" value={bulkExpiry} onChange={(e) => setBulkExpiry(e.target.value)} data-testid="tx-expiry-all" />}
                </Field>
                <Button
                  disabled={!isValidDate(bulkExpiry)}
                  onClick={() => setChoices((prev) => ({ ...prev, expiry: { ...prev.expiry, ...Object.fromEntries(stopRows.map((r) => [r.index, bulkExpiry])) } }))}
                  data-testid="tx-expiry-apply"
                >
                  {t('tx.expiryApply')}
                </Button>
              </div>
              <p className="text-xs text-slate-500">{t('tx.expiryHint')}</p>
            </Card>
          )}

          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-slate-700">{t('filter.status')}</span>
              <Select value={filter} onChange={(e) => setFilter(e.target.value as 'all' | 'attention')} data-testid="tx-filter">
                <option value="all">{t('filter.all')}</option>
                <option value="attention">{t('filter.attention')}</option>
              </Select>
            </label>
          </div>
          <DataTable screen="import.transactions" columnChooser={false} rows={shown} columns={columns} rowKey={(r) => r.index} testId="tx-preview" />

          <Reconciliation plan={plan} tickerOf={tickerOf} />

          {error ? <Alert>{describeError(error, t, { account: (id) => data.accountMap.get(id)?.name, security: (id) => tickerOf(id) }).message}</Alert> : null}
          {!plan.ready && plan.missingColumns.length === 0 && <Alert kind="warning">{t('notReady')}</Alert>}
          <div>
            <Button variant="primary" disabled={!plan.ready || busy} onClick={() => void doImport()} data-testid="tx-import">
              {busy ? t('action.importing') : t('action.import')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function Reconciliation({ plan, tickerOf }: { plan: TxPlan; tickerOf: (id: number) => string }) {
  const { t } = useTranslation(NS);
  const data = useAppData()!;
  const r = plan.recon;
  type Pos = (typeof r.positions)[number];
  const columns: Column<Pos>[] = [
    { id: 'account', header: t('col.account'), cell: (p) => p.accountName, sortValue: (p) => p.accountName },
    { id: 'ticker', header: t('col.ticker'), cell: (p) => <Ltr className="font-medium">{tickerOf(p.securityId)}</Ltr>, sortValue: (p) => tickerOf(p.securityId) },
    { id: 'quantity', header: t('col.quantity'), align: 'end', cell: (p) => <Quantity value={p.quantity} />, sortValue: (p) => p.quantity.toNumber() },
    {
      id: 'avg',
      header: t('col.price'),
      align: 'end',
      cell: (p) => {
        const s = data.securityMap.get(p.securityId);
        return s ? <PriceDisplay price={p.avgCost} unit={s.currency} /> : null;
      },
    },
  ];
  return (
    <Card className="flex flex-col gap-3" >
      <div>
        <h2 className="text-base font-semibold">{t('recon.title')}</h2>
        <p className="text-sm text-slate-600">{t('recon.hint')}</p>
      </div>
      <Counts
        items={[
          { label: t('recon.rowsRead'), value: r.rowsRead, testId: 'tx-count-read' },
          { label: t('recon.toImport'), value: r.toImport, testId: 'tx-count-import' },
          { label: t('recon.openings'), value: r.openings },
          { label: t('recon.skipped'), value: r.skipped, testId: 'tx-count-skipped' },
          { label: t('recon.needingInput'), value: r.needingInput, testId: 'tx-count-needs' },
        ]}
      />
      <div className="text-sm text-slate-700" data-testid="tx-recon-orders">
        {t('recon.orders', { active: r.ordersActive, cancelled: r.ordersCancelled, reduced: r.ordersReduced })}
      </div>
      {plan.existingOrders.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">{t('recon.existingOrders')}</h3>
          <ul className="flex flex-col gap-1 text-sm" data-testid="tx-recon-existing-orders">
            {plan.existingOrders.map((o) => (
              <li key={o.orderId} className="flex flex-wrap gap-x-3">
                <Ltr className="font-medium">{tickerOf(o.securityId)}</Ltr>
                <span>{o.accountName}</span>
                <span className="text-amber-800">
                  {o.action === 'CANCEL'
                    ? t('recon.existingCancelled', { qty: formatQuantity(o.from) })
                    : t('recon.existingReduced', { from: formatQuantity(o.from), to: formatQuantity(o.to) })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <h3 className="text-sm font-semibold">{t('recon.positions')}</h3>
      {r.positions.length ? (
        <DataTable screen="import.recon" rows={r.positions} columns={columns} rowKey={(p) => `${p.accountName}|${p.securityId}`} paged={false} testId="tx-recon-positions" />
      ) : (
        <p className="text-sm text-slate-500">{t('recon.noPositions')}</p>
      )}
      <h3 className="text-sm font-semibold">{t('recon.cash')}</h3>
      <ul className="flex flex-col gap-1 text-sm" data-testid="tx-recon-cash">
        {r.cash.map((c) => (
          <li key={c.accountName} className="flex flex-wrap gap-x-4">
            <span className="font-medium">{c.accountName}</span>
            <Money value={c.cash.USD} currency="USD" />
            <Money value={c.cash.ILS} currency="ILS" />
          </li>
        ))}
      </ul>
    </Card>
  );
}
