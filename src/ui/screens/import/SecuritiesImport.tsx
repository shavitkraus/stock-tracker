// Securities file import (SPEC_ADDENDUM §B): file → preview → Import → summary.
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { commitSecuritiesPlan, type SecuritiesCommitResult } from '../../../services/import/commit';
import {
  DEFAULT_UPDATE_FIELDS,
  planSecurities,
  UPDATE_FIELDS,
  US_EXCHANGE_CHOICES,
  type SecurityPlanRow,
  type UpdateField,
} from '../../../services/import/securitiesCsv';
import { readMasterFile, type MasterExchange, type MasterFile } from '../../../services/master';
import { loadGithubConfig, syncSymbols } from '../../../services/quotesSync';
import { useAppData, useEnv, useWrite } from '../../app/env';
import { DataTable, type Column } from '../../components/DataTable';
import { useConfirm } from '../../components/Dialog';
import { PriceDisplay, SecurityCell } from '../../components/display';
import { Alert, Button, Card, Checkbox, Ltr, Select } from '../../components/ui';
import { describeError } from '../../errors';
import { formatDate } from '../../format';
import { CorrectionList, Counts, FilePicker, NoteList, NS, StatusBadge } from './shared';

type MasterState =
  | { state: 'loading' }
  | { state: 'ok'; file: MasterFile }
  | { state: 'noRepo' }
  | { state: 'failed'; message: string };

function useMasterList(): MasterState {
  const env = useEnv();
  const [master, setMaster] = useState<MasterState>({ state: 'loading' });
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const cfg = await loadGithubConfig(env.db);
        if (!cfg) {
          if (alive) setMaster({ state: 'noRepo' });
          return;
        }
        const file = await Promise.race([
          readMasterFile(cfg),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), MASTER_TIMEOUT_MS)),
        ]);
        if (alive) setMaster({ state: 'ok', file });
      } catch (err) {
        if (alive) setMaster({ state: 'failed', message: err instanceof Error ? err.message : String(err) });
      }
    })();
    return () => {
      alive = false;
    };
  }, [env]);
  return master;
}

const MASTER_TIMEOUT_MS = 20_000;
const SELECTABLE = new Set(['new', 'update', 'unchanged']);

export function SecuritiesImport() {
  const { t } = useTranslation(NS);
  const data = useAppData()!;
  const env = useEnv();
  const confirm = useConfirm();
  const master = useMasterList();
  const { run, error, busy } = useWrite();

  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [exchangeChoice, setExchangeChoice] = useState<Record<number, MasterExchange>>({});
  const [skippedRows, setSkippedRows] = useState<Set<number>>(new Set());
  const [ticks, setTicks] = useState<Record<number, boolean>>({});
  const [priceTicks, setPriceTicks] = useState<Record<number, boolean>>({});
  const [fields, setFields] = useState<Set<UpdateField>>(new Set(DEFAULT_UPDATE_FIELDS));
  const [filter, setFilter] = useState<'all' | 'attention' | 'choice'>('all');
  const [result, setResult] = useState<{ commit: SecuritiesCommitResult; symbols: string | null } | null>(null);

  const masterFile = master.state === 'ok' ? master.file : null;
  const plan = useMemo(
    () =>
      file && master.state !== 'loading'
        ? planSecurities(file.text, { fileName: file.name, master: masterFile, existing: data.securities, choices: { exchange: exchangeChoice } })
        : null,
    [file, master.state, masterFile, data.securities, exchangeChoice],
  );

  const reset = (next: { name: string; text: string } | null) => {
    setFile(next);
    setExchangeChoice({});
    setSkippedRows(new Set());
    setTicks({});
    setPriceTicks({});
    setResult(null);
  };

  const isSelected = (r: SecurityPlanRow) => SELECTABLE.has(r.status) && (ticks[r.index] ?? r.defaultSelected);
  const isPriceTicked = (r: SecurityPlanRow) => priceTicks[r.index] ?? r.priceByDefault;
  const hasPriceChange = (r: SecurityPlanRow) => r.existingId !== undefined && r.changes.includes('price');
  const selected = plan ? plan.rows.filter(isSelected) : [];
  const unresolved = plan ? plan.rows.filter((r) => r.status === 'needsChoice' && !skippedRows.has(r.index)) : [];
  const canImport = Boolean(plan && plan.missingColumns.length === 0 && unresolved.length === 0 && selected.length > 0);
  const choosable = (r: SecurityPlanRow) => r.status === 'needsChoice' || exchangeChoice[r.index] !== undefined || skippedRows.has(r.index);

  async function doImport() {
    if (!plan || !canImport) return;
    if (!(await confirm({ message: t('confirmImport', { count: selected.length }) }))) return;
    const commit = await run((e) =>
      commitSecuritiesPlan(e, plan, {
        selected: new Set(selected.map((r) => r.index)),
        updateFields: fields,
        priceRows: new Set(selected.filter((r) => hasPriceChange(r) && isPriceTicked(r)).map((r) => r.index)),
      }),
    );
    if (!commit) return;
    // After a securities commit the workflow's symbol list must follow (spec §12.1 rule 10).
    let symbols: string | null = null;
    try {
      const cfg = await loadGithubConfig(env.db);
      const sync = await syncSymbols(env, cfg);
      symbols = sync.pendingManual ? t('sec.symbolsPending') : t('sec.symbolsSynced');
    } catch (err) {
      symbols = t('sec.symbolsFailed', { message: err instanceof Error ? err.message : String(err) });
    }
    setResult({ commit, symbols });
  }

  const columns = useMemo<Column<SecurityPlanRow>[]>(
    () => [
      {
        id: 'include',
        header: t('col.include'),
        cell: (r) =>
          SELECTABLE.has(r.status) ? (
            <input
              type="checkbox"
              className="size-5 accent-petrol"
              aria-label={`${t('col.include')} ${r.file.ticker}`}
              checked={isSelected(r)}
              onChange={(e) => setTicks((prev) => ({ ...prev, [r.index]: e.target.checked }))}
              data-testid={`sec-row-include-${r.index}`}
            />
          ) : null,
      },
      { id: 'line', header: t('col.line'), cell: (r) => <Ltr>{r.line}</Ltr>, sortValue: (r) => r.line },
      { id: 'status', header: t('col.status'), cell: (r) => <StatusBadge status={r.status} />, sortValue: (r) => t(`status.${r.status}`) },
      {
        // Ticker and name in one column.
        id: 'ticker',
        header: `${t('col.ticker')} / ${t('col.name')}`,
        cell: (r) => <SecurityCell ticker={r.draft?.ticker ?? r.file.ticker} name={r.draft?.name ?? r.file.name} />,
        sortValue: (r) => r.draft?.ticker ?? r.file.ticker,
      },
      {
        id: 'name',
        header: t('col.name'),
        cell: () => null,
        sortValue: (r) => r.draft?.name ?? r.file.name,
        exportOnly: true,
      },
      {
        id: 'exchange',
        header: t('col.exchange'),
        cell: (r) =>
          choosable(r) ? (
            <Select
              className="min-w-36"
              aria-label={`${t('col.exchange')} ${r.file.ticker}`}
              value={skippedRows.has(r.index) ? 'SKIP' : exchangeChoice[r.index] ?? ''}
              data-testid={`sec-row-exchange-${r.index}`}
              onChange={(e) => {
                const v = e.target.value;
                setSkippedRows((prev) => {
                  const next = new Set(prev);
                  if (v === 'SKIP') next.add(r.index);
                  else next.delete(r.index);
                  return next;
                });
                setExchangeChoice((prev) => {
                  const next = { ...prev };
                  if (v === '' || v === 'SKIP') delete next[r.index];
                  else next[r.index] = v as MasterExchange;
                  return next;
                });
              }}
            >
              <option value="">{t('sec.chooseExchange')}</option>
              {US_EXCHANGE_CHOICES.map((x) => (
                <option key={x} value={x}>
                  {t(`common:exchange.${x}`)}
                </option>
              ))}
              <option value="SKIP">{t('sec.skipRow')}</option>
            </Select>
          ) : r.draft ? (
            <span className={r.verified ? undefined : 'text-slate-500'}>{t(`common:exchange.${r.draft.exchange}`)}</span>
          ) : (
            <Ltr className="text-slate-500">{r.file.exchange}</Ltr>
          ),
        sortValue: (r) => r.draft?.exchange ?? r.file.exchange,
      },
      {
        id: 'type',
        header: t('col.type'),
        cell: (r) => (r.draft ? t(`common:securityType.${r.draft.securityType}`) : r.file.type),
        sortValue: (r) => r.draft?.securityType ?? r.file.type,
      },
      {
        id: 'price',
        header: t('col.price'),
        align: 'end',
        cell: (r) => {
          const price =
            r.draft && r.price !== null ? <PriceDisplay price={r.price} unit={r.draft.currency} /> : <Ltr className="text-slate-500">{r.file.price}</Ltr>;
          if (!hasPriceChange(r) || !fields.has('price')) return price;
          // Per-row choice: automatically priced securities keep their quote unless ticked.
          return (
            <div className="flex flex-col items-end gap-1">
              {price}
              <label className="inline-flex min-h-11 items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  className="size-5 accent-petrol"
                  checked={isPriceTicked(r)}
                  onChange={(e) => setPriceTicks((prev) => ({ ...prev, [r.index]: e.target.checked }))}
                  data-testid={`sec-row-price-${r.index}`}
                />
                {t('sec.usePrice')}
              </label>
              {!r.priceByDefault && !isPriceTicked(r) && <span className="text-xs text-slate-500">{t('sec.autoPriceKept')}</span>}
            </div>
          );
        },
        sortValue: (r) => r.price,
      },
      { id: 'industry', header: t('col.industry'), cell: (r) => r.draft?.industry ?? r.file.industry, sortValue: (r) => r.draft?.industry ?? '', wrap: true, title: (r) => r.draft?.industry ?? r.file.industry },
      { id: 'referenceNo', header: t('col.referenceNo'), cell: (r) => <Ltr>{r.draft?.referenceNo ?? ''}</Ltr> },
      {
        id: 'details',
        header: t('col.details'),
        cell: (r) => (
          <div className="flex min-w-56 flex-col gap-1 whitespace-normal">
            {r.reason && (
              <NoteList
                tone={r.status === 'error' ? 'red' : r.status === 'needsChoice' ? 'amber' : 'slate'}
                items={[t(`reason.${r.reason}`, { line: r.mergedInto !== undefined ? plan?.rows[r.mergedInto]?.line : '' })]}
              />
            )}
            <CorrectionList corrections={r.corrections} />
            {r.status === 'update' && (
              <NoteList items={[t('sec.changes', { fields: r.changes.map((f) => t(`sec.field.${f}`)).join(', ') })]} />
            )}
            <NoteList tone="amber" items={r.warnings.map((w) => t(`warning.${w}`))} />
          </div>
        ),
      },
    ],
    [t, ticks, priceTicks, fields, exchangeChoice, skippedRows, plan],
  );

  const shown = plan
    ? filter === 'all'
      ? plan.rows
      : filter === 'choice'
        ? plan.rows.filter(choosable)
        : plan.rows.filter((r) => r.status !== 'new' || r.corrections.length > 0 || r.warnings.length > 0)
    : [];

  return (
    <div className="flex flex-col gap-4">
      <MasterNotice master={master} />
      {result ? (
        <Card className="flex flex-col gap-3">
          <Alert kind="success">
            {t('sec.summary', { created: result.commit.created, updated: result.commit.updated, skipped: result.commit.skipped })}
          </Alert>
          {result.symbols && <Alert kind="info">{result.symbols}</Alert>}
          <Button className="w-fit" onClick={() => reset(null)} data-testid="sec-import-again">
            {t('action.newImport')}
          </Button>
        </Card>
      ) : (
        <Card className="flex flex-col gap-3">
          <FilePicker testId="sec-file" onFile={reset} />
          {file && <div className="text-sm text-slate-600">{t('file.chosen', { name: file.name })}</div>}
          <p className="text-sm text-slate-600">{t('nothingWritten')}</p>
        </Card>
      )}

      {plan && !result && (
        <>
          {plan.missingColumns.length > 0 && <Alert>{t('file.missingColumns', { columns: plan.missingColumns.join(', ') })}</Alert>}
          <Counts
            items={[
              { label: t('recon.rowsRead'), value: plan.counts.read, testId: 'sec-count-read' },
              { label: t('status.new'), value: plan.counts.new, testId: 'sec-count-new' },
              { label: t('status.update'), value: plan.counts.update },
              { label: t('status.unchanged'), value: plan.counts.unchanged },
              { label: t('status.merged'), value: plan.counts.merged },
              { label: t('status.excluded'), value: plan.counts.excluded, testId: 'sec-count-excluded' },
              { label: t('status.error'), value: plan.counts.error },
              { label: t('status.needsChoice'), value: plan.counts.needsChoice, testId: 'sec-count-needs' },
            ]}
          />
          <Card className="flex flex-col gap-2">
            <div className="text-sm font-medium">{t('sec.updateFields')}</div>
            <div className="flex flex-wrap gap-x-4">
              {UPDATE_FIELDS.map((f) => (
                <Checkbox
                  key={f}
                  label={t(`sec.field.${f}`)}
                  checked={fields.has(f)}
                  data-testid={`sec-field-${f}`}
                  onChange={(e) =>
                    setFields((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(f);
                      else next.delete(f);
                      return next;
                    })
                  }
                />
              ))}
            </div>
            <p className="text-xs text-slate-500">{t('sec.priceNote')}</p>
          </Card>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium text-slate-700">{t('filter.status')}</span>
              <Select value={filter} onChange={(e) => setFilter(e.target.value as 'all' | 'attention' | 'choice')} data-testid="sec-filter">
                <option value="all">{t('filter.all')}</option>
                <option value="attention">{t('filter.attention')}</option>
                <option value="choice">{t('filter.choice')}</option>
              </Select>
            </label>
          </div>
          <DataTable screen="import.securities" columnChooser={false} rows={shown} columns={columns} rowKey={(r) => r.index} testId="sec-preview" />
          {error ? <Alert>{describeError(error, t).message}</Alert> : null}
          {!canImport && plan.missingColumns.length === 0 && <Alert kind="warning">{t('notReady')}</Alert>}
          <div>
            <Button variant="primary" disabled={!canImport || busy} onClick={() => void doImport()} data-testid="sec-import">
              {busy ? t('action.importing') : t('action.import')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

function MasterNotice({ master }: { master: MasterState }) {
  const { t } = useTranslation(NS);
  if (master.state === 'loading') return <Alert kind="info">{t('master.loading')}</Alert>;
  if (master.state === 'ok') return <Alert kind="info">{t('master.ok', { date: formatDate(master.file.generatedAt.slice(0, 10)) })}</Alert>;
  if (master.state === 'noRepo') return <Alert kind="warning">{t('master.noRepo')}</Alert>;
  return (
    <Alert kind="warning" className="text-sm">
      {t('master.unavailable', { message: master.message })}
    </Alert>
  );
}
