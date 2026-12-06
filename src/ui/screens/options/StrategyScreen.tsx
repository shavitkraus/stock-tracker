// One strategy (SPEC_ADDENDUM §D.4): for a catalogue strategy, its bias and risk tags, summary,
// legs and payoff diagram; for every strategy, the owner's notes (editable here), the "show in
// list" switch, its options (every account) with Close / Edit / Delete, and their total premium and
// realised P/L. The owner's own strategies can also be renamed and deleted; catalogue ones cannot.
import { ArrowLeft, ArrowRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { nowInJerusalem } from '../../../domain/dates';
import { payoffCurve, type CatalogStrategy } from '../../../domain/strategyCatalog';
import type { OptionStrategy } from '../../../domain/types';
import { setStrategyVisible, updateStrategyNotes } from '../../../services/options';
import { useAppData, useWrite } from '../../app/env';
import { useUi } from '../../app/uiStore';
import { Money } from '../../components/display';
import { Alert, Button, Card, Checkbox, Field, Ltr, ScreenHeader, Textarea, cx } from '../../components/ui';
import { describeError } from '../../errors';
import { formatMoney, formatQuantity } from '../../format';
import { BIAS_STYLE, BiasIcon, Tag, useCatalogText, type RiskKey } from './catalogText';
import { OptionTable } from './OptionTable';
import { idParam, optionRow, optionTotals } from './optionRows';
import { PayoffDiagram } from './PayoffDiagram';
import { PlMoney } from './PlMoney';
import { StrategyDialog } from './StrategyDialog';
import { useDeleteStrategy } from './StrategiesScreen';
import { catalogEntryOf } from './strategyList';
import { netPremium, riskBounds, strategyExtremes } from './strategyRisk';

const BOUND_WORD = { LIMITED: 'limited', LARGE: 'large', UNLIMITED: 'unlimited' } as const;

/** Risk tag keys: limited / large (bounded only by a price of 0) / unlimited, for profit and loss. */
export function riskKeys(entry: CatalogStrategy): RiskKey[] {
  const r = riskBounds(entry);
  return [`${BOUND_WORD[r.maxProfit]}Profit`, `${BOUND_WORD[r.maxLoss]}Loss`] as RiskKey[];
}

export function StrategyScreen() {
  const { t } = useTranslation('options');
  const data = useAppData();
  const navigate = useNavigate();
  const { id } = useParams();
  const dir = useUi((s) => (s.language === 'he' ? 'rtl' : 'ltr'));
  const { remove, error, setError } = useDeleteStrategy();
  const [editing, setEditing] = useState(false);
  const today = nowInJerusalem().date;
  const strategyId = idParam(id);
  const strategy = strategyId !== null ? data?.strategyMap.get(strategyId) : undefined;
  const entry = strategy ? catalogEntryOf(strategy) : null;
  const text = useCatalogText();

  const rows = useMemo(
    () =>
      data && strategy
        ? data.options.filter((o) => o.strategyId === strategy.id).map((o) => optionRow(o, data.securityMap, data.strategyMap, today))
        : [],
    [data, strategy, today],
  );
  const totals = useMemo(() => optionTotals(rows), [rows]);

  if (!data) return <p>{t('common:common.loading')}</p>;
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;
  const back = (
    <Button onClick={() => navigate('/options/strategies')} data-testid="strategy-back">
      <BackIcon className="size-4" />
      {t('strategies.title')}
    </Button>
  );
  if (!strategy) {
    return (
      <div className="flex flex-col gap-3">
        <ScreenHeader title={t('strategies.title')}>{back}</ScreenHeader>
        <Alert>{t('common:error.notFound')}</Alert>
      </div>
    );
  }

  const openCount = rows.filter((r) => r.state === 'OPEN').length;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ScreenHeader
        title={
          <span className={cx('inline-flex items-center gap-2', entry && BIAS_STYLE[entry.bias].text)}>
            {entry && <BiasIcon bias={entry.bias} label={text.bias(entry.bias)} />}
            <Ltr className="break-all">{strategy.name}</Ltr>
          </span>
        }
      >
        {back}
        {!entry && (
          <>
            <Button onClick={() => setEditing(true)} data-testid="strategy-edit">
              <Pencil className="size-4" />
              {t('strategies.detail.edit')}
            </Button>
            <Button
              onClick={() =>
                void remove(strategy, rows.length).then((n) => {
                  if (n !== undefined) navigate('/options/strategies', { replace: true });
                })
              }
              data-testid="strategy-delete"
            >
              <Trash2 className="size-4 text-red-600" />
              {t('strategies.detail.delete')}
            </Button>
          </>
        )}
        <Button variant="primary" onClick={() => navigate(`/options/new?strategy=${strategy.id}`)} data-testid="strategy-add-option">
          <Plus className="size-4" />
          {t('strategies.detail.addOption')}
        </Button>
      </ScreenHeader>

      {error !== null && (
        <Alert kind="error">
          <span className="flex items-start justify-between gap-2">
            <span>
              {t('deleteFailed')}: {describeError(error, t).message}
            </span>
            <button type="button" className="text-xs underline" onClick={() => setError(null)}>
              {t('common:action.close')}
            </button>
          </span>
        </Alert>
      )}

      {entry && <CatalogPart entry={entry} name={strategy.name} />}

      <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
        <NotesEditor key={strategy.id} strategy={strategy} />
        <Card className="flex flex-col gap-2 p-3">
          <VisibleToggle strategy={strategy} />
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm" data-testid="strategy-totals">
            <Figure label={t('strategies.detail.open')}>{openCount}</Figure>
            <Figure label={t('strategies.detail.premium')}>
              <Money value={totals.premium} currency="USD" className="font-semibold" />
            </Figure>
            <Figure label={t('strategies.detail.pl')}>
              {totals.closedCount > 0 ? <PlMoney value={totals.realisedPl} className="font-semibold" /> : '—'}
            </Figure>
          </div>
          <p className="text-xs text-slate-500">{t('strategies.allAccounts')}</p>
        </Card>
      </div>

      <h2 className="text-base font-semibold">{t('strategies.detail.options')}</h2>
      <OptionTable rows={rows} screen="strategy-options" exportName="strategy-options" testId="strategy-options" showStrategy={false} />

      {editing && !entry && <StrategyDialog strategy={strategy} onClose={() => setEditing(false)} onSaved={() => setEditing(false)} />}
    </div>
  );
}

/** Tags, summary, legs and payoff diagram of a catalogue strategy. */
function CatalogPart({ entry, name }: { entry: CatalogStrategy; name: string }) {
  const { t } = useTranslation('options');
  const text = useCatalogText();
  const curve = useMemo(() => payoffCurve(entry), [entry]);
  const risks = riskKeys(entry);
  const summary = text.summary(entry.key);
  const legs = text.legs(entry.key);
  const BiasGlyph = BIAS_STYLE[entry.bias].icon;
  return (
    <Card className="flex min-w-0 flex-col gap-3 p-3">
      <h2 className="sr-only">{t('strategies.detail.about')}</h2>
      <div className="flex flex-wrap items-center gap-2">
        <Tag className={BIAS_STYLE[entry.bias].chip}>
          <BiasGlyph className="size-3.5" aria-hidden="true" />
          {text.bias(entry.bias)}
        </Tag>
        {risks.map((r) => (
          <Tag
            key={r}
            className={
              r === 'unlimitedLoss'
                ? 'border-red-300 bg-white text-red-800'
                : r === 'largeLoss'
                  ? 'border-amber-400 bg-white text-amber-900'
                  : 'border-slate-300 bg-white text-slate-700'
            }
          >
            {text.risk(r)}
          </Tag>
        ))}
        <Tag className="border-slate-200 bg-slate-50 text-slate-600">
          {text.level(entry.level)} · {text.group(entry.group)}
        </Tag>
        <span className="text-xs text-slate-500">{t('strategies.detail.builtIn')}</span>
      </div>
      {summary && <p className="text-sm whitespace-pre-line text-slate-800">{summary}</p>}
      {legs && (
        <p className="text-sm text-slate-700">
          <span className="font-medium">{t('strategies.detail.legs')}: </span>
          {legs}
        </p>
      )}
      <WorkedExample entry={entry} breakevens={curve?.breakevens ?? null} />
      {curve ? (
        <PayoffDiagram entry={entry} curve={curve} name={name} riskText={risks.map((r) => text.risk(r)).join(', ')} />
      ) : (
        <Alert kind="info">{t('strategies.diagram.multiExpiry')}</Alert>
      )}
    </Card>
  );
}

/** The example's legs, then its net premium, best and worst P/L at expiry, and breakevens. */
function WorkedExample({ entry, breakevens }: { entry: CatalogStrategy; breakevens: readonly number[] | null }) {
  const { t } = useTranslation('options');
  const multi = entry.legs.some((l) => (l.expiry ?? 'NEAR') === 'FAR');
  const net = netPremium(entry);
  const ext = strategyExtremes(entry);
  const usd = (n: number) => formatMoney(n, 'USD');
  const num = (n: number) => formatQuantity(Math.round(n * 100) / 100);
  const extreme = (v: number | null | undefined) => (ext === null ? t('strategies.example.multiExpiry') : v === null || v === undefined ? t('strategies.example.unlimited') : usd(v));
  const th = 'px-2 py-1 text-start font-medium text-slate-600';
  const td = 'px-2 py-1';
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-labelledby={`example-${entry.key}`}>
      <h3 id={`example-${entry.key}`} className="text-sm font-semibold text-slate-800">
        {t('strategies.example.title')}
      </h3>
      <div className="max-w-full overflow-x-auto">
        <table className="text-sm" data-testid="strategy-example-legs">
          <thead className="border-b border-slate-200">
            <tr>
              <th scope="col" className={th}>{t('strategies.example.colSide')}</th>
              <th scope="col" className={th}>{t('strategies.example.colQty')}</th>
              <th scope="col" className={th}>{t('strategies.example.colType')}</th>
              <th scope="col" className={th}>{t('strategies.example.colStrike')}</th>
              <th scope="col" className={th}>{t('strategies.example.colPremium')}</th>
              {multi && <th scope="col" className={th}>{t('strategies.example.colExpiry')}</th>}
            </tr>
          </thead>
          <tbody>
            {entry.legs.map((l, i) => (
              <tr key={i} className="border-b border-slate-100 last:border-b-0">
                <td className={td}>{t(`side.${l.side}`)}</td>
                <td className={td}>{l.kind === 'STOCK' ? t('strategies.example.qtyStock', { count: l.qty }) : <Ltr>{num(l.qty)}</Ltr>}</td>
                <td className={td}>{t(`strategies.example.type.${l.kind}`)}</td>
                <td className={td}>
                  {l.strike !== undefined ? (
                    <Ltr>
                      {num(l.strike)}
                      {l.label ? ` (${l.label})` : ''}
                    </Ltr>
                  ) : (
                    '—'
                  )}
                </td>
                <td className={td}>
                  <Ltr>{num(l.premium)}</Ltr>
                </td>
                {multi && <td className={td}>{t(`strategies.example.expiry.${l.expiry ?? 'NEAR'}`)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-600">{t('strategies.example.premiumHint')}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" data-testid="strategy-example-figures">
        <dt className="text-slate-600">
          {net.kind === 'DEBIT' ? t('strategies.example.netDebit') : net.kind === 'CREDIT' ? t('strategies.example.netCredit') : t('strategies.example.netEven')}
        </dt>
        <dd>
          <Ltr>{usd(net.amount)}</Ltr>
        </dd>
        <dt className="text-slate-600">{t('strategies.example.maxProfit')}</dt>
        <dd>
          <Ltr>{extreme(ext?.maxProfit)}</Ltr>
        </dd>
        <dt className="text-slate-600">{t('strategies.example.maxLoss')}</dt>
        <dd>
          <Ltr>{extreme(ext?.maxLoss)}</Ltr>
        </dd>
        <dt className="text-slate-600">{t('strategies.example.breakevens')}</dt>
        <dd>
          {breakevens === null ? (
            t('strategies.example.multiExpiry')
          ) : breakevens.length ? (
            <Ltr>{breakevens.map(num).join(', ')}</Ltr>
          ) : (
            t('strategies.example.breakevensNone')
          )}
        </dd>
      </dl>
    </section>
  );
}

function NotesEditor({ strategy }: { strategy: OptionStrategy }) {
  const { t } = useTranslation('options');
  const { run, error, busy } = useWrite();
  const [notes, setNotes] = useState(strategy.notes ?? '');
  const [saved, setSaved] = useState(false);
  const changed = (notes.trim() || null) !== strategy.notes;
  return (
    <Card className="flex flex-col gap-2 p-3">
      <form
        className="flex flex-col gap-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void run(async (env) => {
            await updateStrategyNotes(env, strategy.id, notes);
            return true;
          }).then((ok) => setSaved(ok === true));
        }}
      >
        <Field label={t('strategies.detail.notes')}>
          {(p) => (
            <Textarea
              {...p}
              value={notes}
              placeholder={t('strategies.detail.notesPlaceholder')}
              onChange={(e) => {
                setNotes(e.target.value);
                setSaved(false);
              }}
              className="min-h-28"
              data-testid="strategy-notes-edit"
            />
          )}
        </Field>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {saved && !changed && (
            <span role="status" className="text-xs text-emerald-700">
              {t('strategies.detail.notesSaved')}
            </span>
          )}
          <Button type="submit" variant="primary" disabled={busy || !changed} data-testid="strategy-notes-save">
            {t('strategies.detail.notesSave')}
          </Button>
        </div>
        {error !== null && (
          <Alert>
            {t('strategies.detail.notesFailed')}: {describeError(error, t).message}
          </Alert>
        )}
      </form>
    </Card>
  );
}

function VisibleToggle({ strategy }: { strategy: OptionStrategy }) {
  const { t } = useTranslation('options');
  const { run, error, busy } = useWrite();
  return (
    <div className="flex flex-col gap-1">
      <Checkbox
        label={t('strategies.detail.visible')}
        checked={strategy.visible}
        onChange={(e) => {
          // Not disabled while saving (that would drop keyboard focus); a click meanwhile is ignored.
          if (!busy) void run((env) => setStrategyVisible(env, strategy.id, e.target.checked));
        }}
        data-testid="strategy-visible"
      />
      {!strategy.visible && <p className="text-xs text-slate-600">{t('strategies.detail.hiddenNote')}</p>}
      {error !== null && (
        <Alert>
          {t('strategies.detail.visibleFailed')}: {describeError(error, t).message}
        </Alert>
      )}
    </div>
  );
}

function Figure({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col">
      <span className="text-xs text-slate-500">{label}</span>
      <span>{children}</span>
    </div>
  );
}
