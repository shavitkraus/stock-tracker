// Broker statement import (SPEC_ADDENDUM §M, §P): file and account → preview → Import →
// summary, with an error file of the rows that could not be loaded. The same file can instead be
// compared with what is in the system (§O, BrokerCompare).
import { useQuery } from '@tanstack/react-query';
import { FileDown, List } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  planBroker, suggestedTransferPrice, type BrokerChoices, type BrokerFile, type BrokerLinks, type BrokerPlan, type BrokerPlanRow, type BrokerShortfall,
} from '../../../services/import/brokerCsv';
import { accountOfFile, readBrokerFile } from '../../../services/import/brokerFile';
import { suggestLinks } from '../../../services/import/mizrahi';
import { commitBrokerPlan, type BrokerCommitResult } from '../../../services/import/commit';
import { parseNumberCell } from '../../../services/import/csv';
import { listImportBatches } from '../../../services/import/undo';
import { useAppData, useEnv, useWrite } from '../../app/env';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { DateTimeCell, Money, PriceDisplay, Quantity } from '../../components/display';
import { SecurityPicker } from '../../components/SecurityPicker';
import { Alert, Button, Card, Checkbox, cx, Field, Input, Ltr, Select } from '../../components/ui';
import { describeError } from '../../errors';
import { downloadWorkbook } from '../../export/excel';
import { formatAmount, formatDate, formatQuantity, parseNumberInput } from '../../format';
import { BrokerCompare, useIgnoredLines } from './BrokerCompare';
import { brokerErrorSheets, reasonText } from './brokerErrorFile';
import { shownAmount, txTypeLabel } from '../../txLabel';
import { Counts, FilePicker, NoteList, NS, StatusBadge, type PickedFile } from './shared';

type Mode = 'import' | 'compare';
/** The chosen file outlives the screen: the owner opens a transaction from the comparison and comes back. */
const kept: { file: BrokerFile | null; account: number | null; mode: Mode } = { file: null, account: null, mode: 'import' };

export function BrokerImport() {
  const { t, i18n } = useTranslation(NS);
  const data = useAppData()!;
  const env = useEnv();
  const confirm = useConfirm();
  const { run, error, busy } = useWrite();
  const navigate = useNavigate();
  const [file, setFileState] = useState(kept.file);
  const [account, setAccountState] = useState(kept.account);
  const [mode, setModeState] = useState(kept.mode);
  const setFile = (f: BrokerFile | null) => setFileState((kept.file = f));
  const setAccount = (id: number | null) => setAccountState((kept.account = id));
  const setMode = (m: Mode) => setModeState((kept.mode = m));
  const [choices, setChoices] = useState<BrokerChoices>({});
  const [ignored] = useIgnoredLines();
  const [result, setResult] = useState<{ plan: BrokerPlan; saved: BrokerCommitResult } | null>(null);

  // The account this broker account was imported into last time is offered again.
  const batches = useQuery({ queryKey: ['importBatches'], queryFn: () => listImportBatches(env.db) }).data;
  const remembered = file?.account
    ? batches?.find((b) => b.kind === 'broker' && !b.undoneAt && b.report?.brokerAccount === file.account)?.report?.accountId
    : undefined;
  const named = file ? accountOfFile(file, data.accounts) : undefined;
  const accountId = account ?? (typeof remembered === 'number' && data.accountMap.has(remembered) ? remembered : (named?.id ?? null));
  const target = accountId === null ? undefined : data.accountMap.get(accountId);

  const plan = useMemo(
    () => (file && !file.problem && target ? planBroker(file, { account: target, securities: data.securities, transactions: data.transactions }, { ...choices, ignored: new Set(ignored), defaults: { heldNote: t('broker.heldNote') } }) : null),
    [file, target, data.securities, data.transactions, choices, ignored, t],
  );

  async function open(f: PickedFile) {
    const opened = await readBrokerFile(f.bytes, f.name);
    setResult(null);
    setAccount(null);
    setChoices({ links: suggestLinks(opened, data.securities) });
    setFile(opened);
  }

  function chooseAccount(id: number | null) {
    setAccount(id);
    setChoices((prev) => ({ links: prev.links }));
  }

  const link = (symbol: string, target: number | 'new' | null) =>
    setChoices((prev) => {
      const links: BrokerLinks = { ...prev.links };
      if (target === null) delete links[symbol];
      else links[symbol] = target;
      return { ...prev, links };
    });
  function handle(s: BrokerShortfall, handling: BrokerShortfall['handling']) {
    setChoices((prev) => {
      const beyond = { ...prev.beyond };
      if (handling === 'short') beyond[s.securityId] = { kind: 'short' };
      else if (handling === 'transfer') beyond[s.securityId] = { kind: 'transfer', price: suggestedTransferPrice(s.salePrice), note: t(s.heldBefore ? 'broker.heldNote' : 'broker.transferNote') };
      else beyond[s.securityId] = { kind: 'manual' };
      return { ...prev, beyond };
    });
  }
  const setTransferPrice = (id: number, price: number | null) =>
    setChoices((prev) => ({ ...prev, beyond: { ...prev.beyond, [id]: { kind: 'transfer', price, note: t('broker.transferNoteManual') } } }));

  const saveErrors = (p: BrokerPlan) => downloadWorkbook('broker_errors', brokerErrorSheets(p, t, i18n.dir() === 'rtl'));

  async function doImport() {
    if (!plan) return;
    if (!(await confirm({ message: t('broker.confirm', { count: plan.counts.ready, account: plan.accountName, errors: plan.counts.error }) }))) return;
    const saved = await run((e) => commitBrokerPlan(e, plan));
    if (!saved) return;
    if (plan.counts.error > 0) saveErrors(plan);
    setResult({ plan, saved });
    setFile(null);
  }

  // A negative id is a security the import will create; its number is its ticker.
  const tickerOf = (id: number) => data.securityMap.get(id)?.ticker ?? String(Math.abs(id));
  const unitOf = (id: number | null) => (id === null ? 'USD' : id < 0 ? 'ILS' : (data.securityMap.get(id)?.currency ?? 'USD'));
  const errorButton = (p: BrokerPlan) => (
    <Button className="w-fit" onClick={() => saveErrors(p)} data-testid="broker-error-file">
      <FileDown className="size-4" />
      {t('broker.errorFile')}
    </Button>
  );

  if (result) {
    const { plan: p, saved } = result;
    return (
      <Card className="flex flex-col gap-3">
        <Alert kind="success">{t('broker.summary', { imported: saved.imported, account: p.accountName, duplicates: saved.duplicates })}</Alert>
        {saved.openings > 0 && <Alert kind="info">{t('broker.summaryOpenings', { count: saved.openings })}</Alert>}
        {saved.errors > 0 && <Alert kind="warning">{t('broker.summaryErrors', { count: saved.errors })}</Alert>}
        {saved.cancelledOrders + saved.reducedOrders > 0 && (
          <Alert kind="info">{t('broker.summaryOrders', { cancelled: saved.cancelledOrders, reduced: saved.reducedOrders })}</Alert>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => navigate(`/transactions?batch=${saved.batchId}`)} data-testid="broker-show-loaded">
            <List className="size-4" />
            {t('history.show')}
          </Button>
          {p.rows.some((r) => r.status !== 'ready') && errorButton(p)}
          <Button onClick={() => setResult(null)} data-testid="broker-import-again">
            {t('action.newImport')}
          </Button>
        </div>
      </Card>
    );
  }

  const columns: Column<BrokerPlanRow>[] = [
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
            onChange={(e) => {
              const on = e.target.checked;
              setChoices((prev) => ({ ...prev, include: { ...prev.include, [r.index]: on } }));
            }}
            data-testid={`broker-include-${r.index}`}
          />
        ) : null,
    },
    { id: 'line', header: t('col.line'), cell: (r) => <Ltr>{r.line}</Ltr>, sortValue: (r) => r.line },
    { id: 'date', header: t('col.date'), cell: (r) => <DateTimeCell date={r.file.date} time={null} />, sortValue: (r) => r.seq },
    { id: 'status', header: t('col.status'), cell: (r) => <StatusBadge status={r.status} />, sortValue: (r) => t(`status.${r.status}`) },
    {
      id: 'type',
      header: t('broker.col.type'),
      cell: (r) => (r.txs.length ? r.txs.map((x) => txTypeLabel(t, x.type, x.amount)).join(' + ') : <Ltr>{r.file.type}</Ltr>),
      sortValue: (r) => r.file.type,
    },
    {
      id: 'ticker',
      header: t('col.ticker'),
      cell: (r) => (
        <span className="inline-flex flex-col leading-tight">
          <Ltr className="font-medium">{r.securityId === null ? r.file.symbol : tickerOf(r.securityId)}</Ltr>
          <Ltr className="max-w-56 truncate text-xs text-slate-500">{r.file.description}</Ltr>
        </span>
      ),
      sortValue: (r) => r.file.symbol,
    },
    {
      id: 'quantity',
      header: t('col.quantity'),
      align: 'end',
      cell: (r) => (r.txs[0]?.quantity != null ? <Quantity value={r.txs[0].quantity} /> : r.txs.length ? null : <Ltr>{r.file.quantity}</Ltr>),
    },
    {
      id: 'price',
      header: t('col.price'),
      align: 'end',
      cell: (r) => {
        const x = r.txs[0];
        if (x?.type === 'FX_CONVERSION') return <Ltr>{x.fxRateIlsPerUsd}</Ltr>;
        return x?.price != null ? <PriceDisplay price={x.price} unit={unitOf(x.securityId)} /> : x ? null : <Ltr>{r.file.price}</Ltr>;
      },
    },
    {
      id: 'amount',
      header: t('col.amount'),
      align: 'end',
      cell: (r) => {
        const x = r.txs[0];
        if (x?.type === 'FX_CONVERSION') {
          return (
            <span className="inline-flex flex-col">
              <Money value={-x.fxFromAmount!} currency={x.fxFromCurrency} />
              <Money value={x.fxToAmount!} currency={x.fxFromCurrency === 'ILS' ? 'USD' : 'ILS'} />
            </span>
          );
        }
        if (x?.amount != null) return <Money value={shownAmount(x.type, x.amount)} currency={x.currency} />;
        const net = parseNumberCell(r.file.net);
        return typeof net === 'number' ? <Money value={net} currency={netCurrency(r)} /> : null;
      },
    },
    {
      id: 'commission',
      header: t('col.commission'),
      align: 'end',
      cell: (r) => {
        const fee = r.txs[0]?.type === 'FX_CONVERSION' ? r.txs[1]?.amount : r.txs[0]?.commission;
        return fee ? <Money value={fee} currency={r.txs[0]?.currency ?? 'USD'} /> : null;
      },
    },
    {
      id: 'details',
      header: t('col.details'),
      cell: (r) => (
        <div className="flex min-w-56 flex-col gap-1 whitespace-normal">
          {r.reason && <NoteList tone={r.status === 'error' ? 'red' : 'slate'} items={[reasonText(t, r)]} />}
          <NoteList tone="amber" items={r.warnings.map((w) => t(`warning.${w}`))} />
        </div>
      ),
    },
  ];

  /** The file's own net amount: Interactive Brokers writes every row in dollars. */
  function netCurrency(r: BrokerPlanRow) {
    return file?.format !== 'ibkr' && r.file.currency === 'ILS' ? 'ILS' : 'USD';
  }
  const unloaded = (['USD', 'ILS'] as const)
    .map((currency) => ({
      currency,
      value: plan?.rows.filter((r) => r.status === 'error' && netCurrency(r) === currency).reduce((sum, r) => sum + (parseNumberCell(r.file.net) ?? 0), 0) ?? 0,
    }))
    .filter((x) => x.value !== 0);
  const symbolOf = (currency: string) => (currency === 'ILS' ? '₪' : '$');
  const links = Object.entries(choices.links ?? {});
  const inDollars = (symbol: string) => file?.rows.find((r) => r.file.symbol === symbol)?.file.currency === 'USD';
  const linkable = (dollars: boolean, except?: number) =>
    data.securities.filter((s) => (s.currency === 'USD') === dollars && !s.referenceNo && (s.id === except || !links.some(([, target]) => target === s.id)));
  const numbers = plan
    ? [...plan.unlinked.map((u) => ({ ...u, target: null })), ...plan.links.map((l) => ({ ...l, target: choices.links![l.symbol]! }))].sort((a, b) => a.symbol.localeCompare(b.symbol))
    : [];
  /** The last price in the file, in dollars or shekels, to compare with the security's own. */
  const filePrice = (symbol: string) => {
    const price = parseNumberCell(file?.rows.find((r) => r.file.symbol === symbol)?.file.price ?? '');
    return typeof price === 'number' ? (inDollars(symbol) ? price : price / 100) : null;
  };

  return (
    <div className="flex flex-col gap-4">
      <Card className="flex flex-col gap-3">
        <p className="text-sm text-slate-600">{t('broker.hint')}</p>
        {file && <p className="text-sm font-medium">{t('file.chosen', { name: file.fileName })}</p>}
        <FilePicker excel onFile={open} testId="broker-file" />
        {file?.problem && <Alert>{t(`broker.problem.${file.problem}`, { columns: file.missingColumns.join(', '), currency: file.baseCurrency ?? '' })}</Alert>}
        {file && !file.problem && (
          <div className="flex flex-wrap items-end gap-4">
            <Field label={t('broker.account')}>
              {(p) => (
                <Select {...p} className="min-w-56" value={accountId ?? ''} onChange={(e) => chooseAccount(e.target.value ? Number(e.target.value) : null)} data-testid="broker-account">
                  <option value="">{t('broker.chooseAccount')}</option>
                  {data.accounts
                    .filter((a) => a.isActive)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
            <p className="pb-2 text-sm text-slate-600">
              {t(`broker.format.${file.format}`)}
              {file.account && (
                <>
                  {' · '}
                  {t('broker.fileAccount')} <Ltr>{file.account}</Ltr>
                </>
              )}
              {file.period && (
                <>
                  {' · '}
                  <Ltr>{file.period}</Ltr>
                </>
              )}
            </p>
          </div>
        )}
      </Card>

      {plan && file && target && (
        <div role="group" aria-label={t('compare.mode')} className="flex w-fit overflow-hidden rounded-lg border border-line bg-white">
          {(['import', 'compare'] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={mode === m}
              onClick={() => setMode(m)}
              className={cx('min-h-11 px-4 text-sm font-medium', mode === m ? 'bg-petrol-600 text-white' : 'text-slate-600 hover:bg-slate-50')}
              data-testid={`broker-mode-${m}`}
            >
              {t(`compare.${m}Mode`)}
            </button>
          ))}
        </div>
      )}

      {plan && numbers.length > 0 && (
        <Card className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">{t('broker.linkTitle')}</h2>
          <p className="text-sm text-slate-600">{t(file?.format === 'mizrahi' ? 'broker.linkHintMizrahi' : 'broker.linkHint')}</p>
          {numbers.map((n) => {
            const chosen = typeof n.target === 'number' ? data.securityMap.get(n.target) : undefined;
            const price = filePrice(n.symbol);
            return (
              <div key={n.symbol} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-100 pt-2" data-testid={`broker-link-${n.symbol}`}>
                <span className="inline-flex min-w-48 flex-col leading-tight">
                  <span className="font-medium">{n.name}</span>
                  <span className="text-xs text-slate-500">
                    <Ltr>{n.symbol}</Ltr>
                    {price !== null && (
                      <>
                        {' · '}
                        {t('broker.linkPrice')} <Money value={price} currency={inDollars(n.symbol) ? 'USD' : 'ILS'} />
                      </>
                    )}
                  </span>
                </span>
                <div className="w-72 max-w-full">
                  <SecurityPicker
                    securities={linkable(inDollars(n.symbol), chosen?.id)}
                    value={chosen?.id ?? null}
                    onChange={(id) => link(n.symbol, id)}
                    disabled={n.target === 'new'}
                    placeholder={t('broker.linkChoose')}
                    id={`broker-link-pick-${n.symbol}`}
                  />
                </div>
                {!inDollars(n.symbol) && (
                  <Checkbox
                    label={t('broker.linkNew')}
                    checked={n.target === 'new'}
                    onChange={(e) => link(n.symbol, e.target.checked ? 'new' : null)}
                    data-testid={`broker-link-new-${n.symbol}`}
                  />
                )}
                {chosen?.currentPrice != null && (
                  <span className="text-xs text-slate-500">
                    {t('broker.linkCurrent')} <PriceDisplay price={chosen.currentPrice} unit={chosen.currency} />
                  </span>
                )}
              </div>
            );
          })}
        </Card>
      )}
      {mode === 'compare' && file && plan && target && <BrokerCompare file={file} account={target} links={choices.links} />}

      {plan && mode === 'import' && (
        <>
          <Card className="flex flex-col gap-3">
            <Counts
              items={[
                { label: t('recon.rowsRead'), value: plan.rows.length },
                { label: t('status.ready'), value: plan.counts.ready, testId: 'broker-ready' },
                { label: t('broker.errors'), value: plan.counts.error, testId: 'broker-errors' },
                { label: t('broker.duplicates'), value: plan.counts.duplicate, testId: 'broker-duplicates' },
                { label: t('broker.noAction'), value: plan.counts.excluded + plan.counts.skipped },
              ]}
            />
            {plan.cashCheck && (
              <Alert kind={plan.cashCheck.ok ? 'success' : 'warning'}>
                {t(plan.cashCheck.ok ? 'broker.cashOk' : 'broker.cashDiff', {
                  expected: `${symbolOf(plan.cashCheck.currency)}${formatAmount(plan.cashCheck.expected)}`,
                  computed: `${symbolOf(plan.cashCheck.currency)}${formatAmount(plan.cashCheck.computed)}`,
                })}
              </Alert>
            )}
            {plan.format === 'mizrahi' && <Alert kind="info">{t('broker.tradesOnly')}</Alert>}
            <p className="flex flex-wrap items-center gap-x-3 text-sm">
              <span>{t('broker.cashChange')}</span>
              <Money value={plan.cashChange.USD} currency="USD" />
              <Money value={plan.cashChange.ILS} currency="ILS" />
              {unloaded.map((u) => (
                <span key={u.currency} className="text-amber-800">
                  {t('broker.unloaded')} <Money value={u.value} currency={u.currency} />
                </span>
              ))}
            </p>
            {(['ILS', 'USD'] as const)
              .filter((c) => plan.excludedCash[c] !== 0)
              .map((c) => (
                <p key={c} className="text-sm text-slate-600" data-testid={`broker-excluded-${c}`}>
                  {t('broker.excludedCash')} <Money value={plan.excludedCash[c]} currency={c} />
                </p>
              ))}
            {plan.openingCash && (
              <div className="flex flex-wrap items-center gap-x-3 text-sm" data-testid="broker-opening-cash">
                <span>
                  {t('broker.openingCash', { date: formatDate(plan.openingCash.date) })} <Money value={plan.openingCash.amount} currency={plan.openingCash.currency} />
                </span>
                {plan.openingCash.recorded ? (
                  <span className="text-slate-500">{t('broker.openingCashRecorded')}</span>
                ) : (
                  <Checkbox
                    label={t('broker.openingCashLoad')}
                    checked={choices.openingCash !== undefined}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setChoices((prev) => ({ ...prev, openingCash: on ? { note: t('broker.openingCashNote') } : undefined }));
                    }}
                    data-testid="broker-opening-cash-load"
                  />
                )}
              </div>
            )}
          </Card>

          {plan.shortfalls.length > 0 && (
            <Card className="flex flex-col gap-3">
              <h2 className="text-base font-semibold">{t('broker.shortfallTitle')}</h2>
              <p className="text-sm text-slate-600">{t('broker.shortfallHint')}</p>
              {plan.shortfalls.map((s) => (
                <div key={s.securityId} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-slate-100 pt-2" data-testid={`broker-short-${tickerOf(s.securityId)}`}>
                  <span className="inline-flex min-w-20 flex-col leading-tight">
                    <Ltr className="font-semibold">{tickerOf(s.securityId)}</Ltr>
                    <span className="text-xs text-slate-500">
                      {data.securityMap.get(s.securityId)?.name ?? plan.links.find((l) => l.securityId === s.securityId)?.name}
                    </span>
                  </span>
                  <span className="text-sm text-amber-800">{t(s.heldBefore ? 'broker.heldBefore' : 'broker.shortfall', { qty: formatQuantity(s.shortfall), date: formatDate(s.firstDate) })}</span>
                  <Select
                    className="w-auto min-w-56"
                    aria-label={t('broker.handling', { ticker: tickerOf(s.securityId) })}
                    value={s.handling}
                    onChange={(e) => handle(s, e.target.value as BrokerShortfall['handling'])}
                    data-testid={`broker-handling-${tickerOf(s.securityId)}`}
                  >
                    {(s.oversold ? (['short', 'transfer', 'manual'] as const) : (['transfer', 'manual'] as const)).map((h) => (
                      <option key={h} value={h}>
                        {t(`broker.handle.${h === 'manual' && !s.oversold ? 'manualHeld' : h}`)}
                      </option>
                    ))}
                  </Select>
                  {s.handling === 'transfer' && (
                    <label className="flex flex-wrap items-center gap-2 text-sm">
                      {t('broker.transferPrice')} ({unitOf(s.securityId) === 'USD' ? '$' : unitOf(s.securityId) === 'ILA' ? t('broker.agorot') : '₪'})
                      <TransferPrice
                        key={s.securityId}
                        initial={suggestedTransferPrice(s.salePrice)}
                        onChange={(v) => setTransferPrice(s.securityId, v)}
                        testId={`broker-transfer-price-${tickerOf(s.securityId)}`}
                      />
                      <span className="text-xs text-slate-500">
                        {t(s.heldBefore ? 'broker.firstPrice' : 'broker.salePrice')} <PriceDisplay price={s.salePrice} unit={unitOf(s.securityId)} />
                      </span>
                    </label>
                  )}
                </div>
              ))}
            </Card>
          )}

          <DataTable screen="import.broker" columnChooser={false} rows={plan.rows} columns={columns} rowKey={(r) => r.index} testId="broker-preview" />

          {error ? <Alert>{describeError(error, t, { account: (id) => data.accountMap.get(id)?.name, security: tickerOf }).message}</Alert> : null}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy || plan.counts.ready === 0} onClick={() => void doImport()} data-testid="broker-import">
              {busy ? t('action.importing') : t('action.import')}
            </Button>
            {plan.rows.some((r) => r.status !== 'ready') && errorButton(plan)}
          </div>
        </>
      )}
    </div>
  );
}

/** Purchase price of shares transferred in. Text is kept as typed; null is reported while it is not a price. */
function TransferPrice({ initial, onChange, testId }: { initial: number; onChange: (v: number | null) => void; testId: string }) {
  const [text, setText] = useState(String(initial));
  const value = parseNumberInput(text);
  const valid = typeof value === 'number' && value > 0;
  return (
    <Input
      className="w-32"
      dir="ltr"
      inputMode="decimal"
      value={text}
      aria-invalid={!valid}
      onChange={(e) => {
        setText(e.target.value);
        const v = parseNumberInput(e.target.value);
        onChange(typeof v === 'number' && v > 0 ? v : null);
      }}
      data-testid={testId}
    />
  );
}
