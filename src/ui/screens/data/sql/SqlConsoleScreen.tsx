// Data → SQL console (spec §11.2): one statement at a time, read-only by default (enforced by the
// engine's authorizer). Write mode allows one INSERT / UPDATE / DELETE: the engine snapshots the
// database first and audits the statement (origin SQL_CONSOLE). Results can be exported to XLSX,
// CSV or JSON. Schema panel and saved queries on the side (stacked on phones).
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BookMarked, Braces, CheckCircle2, Database, FileSpreadsheet, FileText, Play, Save, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConsoleMode } from '../../../../db/protocol';
import { runConsole, seedStarterQueries, type ConsoleRunResult, type SavedQuery } from '../../../../services/sqlConsole';
import { useEnv } from '../../../app/env';
import { useConfirm } from '../../../components/Dialog';
import { Button, Card, ScreenHeader, cx } from '../../../components/ui';
import { downloadWorkbook } from '../../../export/excel';
import { formatDateTime } from '../../../format';
import { describeDbError, downloadFile, MIME, stampedFileName, type DbErrorText } from '../database/files';
import { ErrorBox } from '../database/RestorePanel';
import { insertText, isRunShortcut, nextTabIndex, statementToRun } from './editorText';
import { resultCsv, resultJson, resultSheet } from './resultExport';
import { ResultGrid } from './ResultGrid';
import { SAVED_KEY, SavedQueries, type SavedDialog } from './SavedQueries';
import { SchemaPanel } from './SchemaPanel';

const NS = 'sqlConsole';
const SIDE_TABS = ['saved', 'schema'] as const;
type SideTab = (typeof SIDE_TABS)[number];
const DRAFT_KEY = 'stock-tracker.sqlConsole.draft';

function loadDraft(): string {
  try {
    return sessionStorage.getItem(DRAFT_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveDraft(sql: string) {
  try {
    sessionStorage.setItem(DRAFT_KEY, sql);
  } catch {
    // storage unavailable: the draft is just not kept
  }
}

type Outcome = { kind: 'result'; result: ConsoleRunResult; mode: ConsoleMode; sql: string } | { kind: 'error'; error: DbErrorText } | null;

export function SqlConsoleScreen() {
  const { t, i18n } = useTranslation(NS);
  const env = useEnv();
  const client = useQueryClient();
  const confirm = useConfirm();
  const editorId = useId();
  const editor = useRef<HTMLTextAreaElement>(null);
  const [sql, setSql] = useState(loadDraft);
  const [mode, setMode] = useState<ConsoleMode>('read');
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [current, setCurrent] = useState<SavedQuery | { id: number; name: string } | null>(null);
  const [dialog, setDialog] = useState<SavedDialog>(null);
  const [side, setSide] = useState<SideTab>('saved');
  const tabIds = useId();

  // WAI-ARIA tabs: arrows move (in RTL "next" is to the left), Home / End jump to the ends.
  function onTabKey(e: React.KeyboardEvent) {
    const next = nextTabIndex(SIDE_TABS.indexOf(side), SIDE_TABS.length, e.key, document.documentElement.dir === 'rtl');
    if (next === null) return;
    e.preventDefault();
    const tab = SIDE_TABS[next]!;
    setSide(tab);
    requestAnimationFrame(() => document.getElementById(`${tabIds}-tab-${tab}`)?.focus());
  }

  // Starter queries once (the service records that it ran, so deleted starters stay deleted).
  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    void seedStarterQueries(env)
      .then(async (added) => {
        if (added > 0) await client.invalidateQueries({ queryKey: SAVED_KEY });
      })
      .catch(() => undefined);
  }, [env, client]);

  useEffect(() => saveDraft(sql), [sql]);

  const run = useCallback(
    async (text: string) => {
      if (running) return;
      setRunning(true);
      setOutcome(null);
      try {
        const result = await runConsole(env, { sql: text, mode });
        setOutcome({ kind: 'result', result, mode, sql: text });
        // A write changed business data: every screen refreshes.
        if (!result.readonly) await client.invalidateQueries();
      } catch (err) {
        setOutcome({ kind: 'error', error: describeDbError(err, t) });
      } finally {
        setRunning(false);
      }
    },
    [env, mode, running, client, t],
  );

  function runFromEditor() {
    const el = editor.current;
    void run(el ? statementToRun(sql, el.selectionStart, el.selectionEnd) : sql);
  }

  const insert = useCallback(
    (text: string) => {
      const el = editor.current;
      const start = el?.selectionStart ?? sql.length;
      const end = el?.selectionEnd ?? sql.length;
      const next = insertText(sql, start, end, text);
      setSql(next.value);
      requestAnimationFrame(() => {
        if (!el) return;
        el.focus();
        el.setSelectionRange(next.caret, next.caret);
      });
    },
    [sql],
  );

  async function toggleWrite() {
    if (mode === 'write') {
      setMode('read');
      return;
    }
    const ok = await confirm({
      title: t('write.confirmTitle'),
      message: (
        <div className="flex flex-col gap-2">
          <p>{t('write.confirm1')}</p>
          <p>{t('write.confirm2')}</p>
          <p>{t('write.confirm3')}</p>
        </div>
      ),
      confirmLabel: t('write.confirmButton'),
      danger: true,
    });
    if (ok) setMode('write');
  }

  function openSaved(q: SavedQuery) {
    setSql(q.sql);
    setCurrent(q);
    editor.current?.focus();
  }

  function runSaved(q: SavedQuery) {
    setSql(q.sql);
    setCurrent(q);
    void run(q.sql);
  }

  function exportAs(kind: 'xlsx' | 'csv' | 'json') {
    if (outcome?.kind !== 'result') return;
    const r = outcome.result;
    if (kind === 'xlsx') downloadWorkbook('sql-result', [resultSheet(r, { name: 'result', rtl: i18n.language === 'he' })]);
    else if (kind === 'csv') downloadFile(stampedFileName('sql-result', 'csv'), resultCsv(r), MIME.csv);
    else downloadFile(stampedFileName('sql-result', 'json'), resultJson(r), MIME.json);
  }

  const result = outcome?.kind === 'result' ? outcome.result : null;
  const currentSaved = current && 'sql' in current ? current : null;

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="sql-console">
      <ScreenHeader title={t('title')} />

      <div className="grid min-w-0 gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
        {/* Side panel: saved queries / schema */}
        <Card className="flex min-w-0 flex-col gap-2 p-3 lg:max-h-[calc(100vh-9rem)] lg:overflow-auto">
          <div role="tablist" aria-label={t('side.label')} className="flex gap-1" onKeyDown={onTabKey}>
            {SIDE_TABS.map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                id={`${tabIds}-tab-${k}`}
                aria-controls={`${tabIds}-panel`}
                aria-selected={side === k}
                tabIndex={side === k ? 0 : -1}
                className={cx(
                  'inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-md text-sm font-medium focus-visible:outline-2 focus-visible:outline-petrol',
                  side === k ? 'bg-petrol-50 text-petrol-800' : 'text-slate-600 hover:bg-slate-50',
                )}
                onClick={() => setSide(k)}
              >
                {k === 'saved' ? <BookMarked className="size-4" /> : <Database className="size-4" />}
                {t(`side.${k}`)}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`${tabIds}-panel`} aria-labelledby={`${tabIds}-tab-${side}`} className="min-w-0">
            {side === 'saved' ? (
              <SavedQueries
                currentId={current?.id ?? null}
                onOpen={openSaved}
                onRun={runSaved}
                dialog={dialog}
                setDialog={setDialog}
                onSaved={(q) => setCurrent((c) => (c && c.id === q.id && 'sql' in c ? { ...c, name: q.name } : { id: q.id, name: q.name }))}
              />
            ) : (
              <SchemaPanel onInsert={insert} />
            )}
          </div>
        </Card>

        <div className="flex min-w-0 flex-col gap-3">
          {/* Mode switch */}
          <div
            className={cx(
              'flex flex-wrap items-center gap-3 rounded-lg border px-3 py-2 text-sm',
              mode === 'write' ? 'border-red-300 bg-red-50 text-red-900' : 'border-emerald-200 bg-emerald-50 text-emerald-900',
            )}
            data-testid="sql-mode"
          >
            {mode === 'write' ? <AlertTriangle className="size-4 shrink-0" /> : <ShieldCheck className="size-4 shrink-0" />}
            <span className="min-w-0 flex-1">{mode === 'write' ? t('write.onNote') : t('write.offNote')}</span>
            <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 font-medium">
              <input
                type="checkbox"
                role="switch"
                aria-checked={mode === 'write'}
                className="size-4 accent-loss"
                checked={mode === 'write'}
                onChange={() => void toggleWrite()}
                data-testid="sql-write-switch"
              />
              {t('write.switch')}
            </label>
          </div>

          {/* Editor */}
          <div className="flex flex-col gap-1">
            <label htmlFor={editorId} className="flex flex-wrap items-baseline justify-between gap-2 text-sm font-medium text-slate-700">
              <span>
                {t('editor.label')}
                {current && (
                  <span className="ms-2 font-normal text-slate-500">
                    — <bdi>{current.name}</bdi>
                  </span>
                )}
              </span>
              <span className="text-xs font-normal text-slate-500">{t('editor.hint')}</span>
            </label>
            <textarea
              id={editorId}
              ref={editor}
              dir="ltr"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              wrap="off"
              className="min-h-48 w-full resize-y overflow-auto rounded-md border border-slate-300 bg-slate-950 p-3 font-mono text-sm leading-relaxed text-slate-100 caret-white focus:border-petrol-500 focus:ring-2 focus:ring-petrol-200 focus:outline-none"
              value={sql}
              onChange={(e) => setSql(e.target.value)}
              onKeyDown={(e) => {
                if (isRunShortcut(e)) {
                  e.preventDefault();
                  runFromEditor();
                }
              }}
              placeholder="SELECT * FROM accounts LIMIT 10"
              data-testid="sql-editor"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant={mode === 'write' ? 'danger' : 'primary'} disabled={running || !sql.trim()} onClick={runFromEditor} data-testid="sql-run">
              <Play className="size-4" />
              {running ? t('editor.running') : mode === 'write' ? t('editor.runWrite') : t('editor.run')}
            </Button>
            <Button disabled={!sql.trim()} onClick={() => setDialog({ kind: 'save', sql, current: currentSaved })} data-testid="sql-save">
              <Save className="size-4" />
              {t('editor.save')}
            </Button>
          </div>

          {/* Outcome */}
          {outcome?.kind === 'error' && <ErrorBox error={outcome.error} />}
          {result && outcome?.kind === 'result' && (
            <div className="flex min-w-0 flex-col gap-2" data-testid="sql-result">
              {!result.readonly && (
                <div role="status" className="rounded-md border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
                  <div className="flex items-center gap-1.5 font-medium">
                    <CheckCircle2 className="size-4" />
                    {t('result.changes', { count: result.changes })}
                  </div>
                  {result.writtenTables.length > 0 && (
                    <div>
                      {t('result.tables')} <bdi className="font-mono text-xs" dir="ltr">{result.writtenTables.join(', ')}</bdi>
                    </div>
                  )}
                  <div>
                    {result.snapshot ? (
                      <>
                        {t('result.snapshot')} <bdi className="font-mono text-xs break-all" dir="ltr">{result.snapshot.name}</bdi> (
                        <bdi dir="ltr">{formatDateTime(result.snapshot.createdAt)}</bdi>) — {t('result.snapshotRestore')}
                      </>
                    ) : (
                      t('result.noSnapshot')
                    )}
                  </div>
                  <div className="text-xs">{t('result.audited')}</div>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-slate-700" role="status">
                  <bdi dir="ltr">{result.rowCount.toLocaleString('en-US')}</bdi> {t('result.rows', { count: result.rowCount })} ·{' '}
                  <bdi dir="ltr">{Math.round(result.elapsedMs).toLocaleString('en-US')} ms</bdi>
                </p>
                {result.columns.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    <Button size="sm" onClick={() => exportAs('xlsx')} disabled={result.rows.length === 0} data-testid="sql-export-xlsx">
                      <FileSpreadsheet className="size-4" />
                      XLSX
                    </Button>
                    <Button size="sm" onClick={() => exportAs('csv')} disabled={result.rows.length === 0} data-testid="sql-export-csv">
                      <FileText className="size-4" />
                      CSV
                    </Button>
                    <Button size="sm" onClick={() => exportAs('json')} disabled={result.rows.length === 0} data-testid="sql-export-json">
                      <Braces className="size-4" />
                      JSON
                    </Button>
                  </div>
                )}
              </div>
              {result.truncated && (
                <div role="status" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                  {t('result.truncated', { shown: result.rows.length.toLocaleString('en-US'), total: result.rowCount.toLocaleString('en-US'), count: result.rowCount })}
                </div>
              )}
              {result.columns.length > 0 && <ResultGrid key={outcome.sql + result.elapsedMs} result={result} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
