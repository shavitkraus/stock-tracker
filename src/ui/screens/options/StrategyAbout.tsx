// What a strategy is, shown in its popup and on its page: a built-in strategy's tags, summary, legs,
// worked example and payoff diagram; the owner's own strategy's direction, explanation and legs.
// Also the small payoff sketch of the strategy cards.
import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { payoffCurve, type CatalogStrategy } from '../../../domain/strategyCatalog';
import type { OptionStrategy, StrategyLeg } from '../../../domain/types';
import { Alert, Ltr, cx } from '../../components/ui';
import { formatMoney, formatQuantity } from '../../format';
import { BIAS_STYLE, Tag, useCatalogText, type RiskKey } from './catalogText';
import { PayoffDiagram } from './PayoffDiagram';
import { payoffGeometry, type PayoffBox } from './payoffGeometry';
import { netPremium, riskBounds, strategyExtremes } from './strategyRisk';

const BOUND_WORD = { LIMITED: 'limited', LARGE: 'large', UNLIMITED: 'unlimited' } as const;

/** Risk tag keys: limited / large (bounded only by a price of 0) / unlimited, for profit and loss. */
export function riskKeys(entry: CatalogStrategy): RiskKey[] {
  const r = riskBounds(entry);
  return [`${BOUND_WORD[r.maxProfit]}Profit`, `${BOUND_WORD[r.maxLoss]}Loss`] as RiskKey[];
}

const SKETCH_BOX: PayoffBox = { width: 120, height: 60, pad: { top: 3, right: 2, bottom: 3, left: 2 }, font: 8, xTickCount: 2 };

/** The shape of the payoff at expiry, without axes. Decorative: the popup has the real diagram. Nothing for multi-expiry strategies. */
export function PayoffSketch({ entry, className }: { entry: CatalogStrategy; className?: string }) {
  const uid = useId().replace(/:/g, '');
  const g = useMemo(() => {
    const curve = payoffCurve(entry);
    return curve && payoffGeometry(curve, SKETCH_BOX);
  }, [entry]);
  if (!g) return null;
  const { width, height } = g.box;
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className={className} aria-hidden="true" style={{ direction: 'ltr' }}>
      <defs>
        <clipPath id={`${uid}-a`}>
          <rect x={0} y={0} width={width} height={g.zeroY} />
        </clipPath>
        <clipPath id={`${uid}-b`}>
          <rect x={0} y={g.zeroY} width={width} height={height - g.zeroY} />
        </clipPath>
      </defs>
      <path d={g.area} clipPath={`url(#${uid}-a)`} className="fill-emerald-500/20" />
      <path d={g.area} clipPath={`url(#${uid}-b)`} className="fill-red-500/20" />
      <line x1={0} x2={width} y1={g.zeroY} y2={g.zeroY} className="stroke-slate-400" strokeWidth={0.75} />
      <path d={g.line} clipPath={`url(#${uid}-a)`} className="fill-none stroke-emerald-600" strokeWidth={2} />
      <path d={g.line} clipPath={`url(#${uid}-b)`} className="fill-none stroke-red-600" strokeWidth={2} />
    </svg>
  );
}

/** "2 × buy CALL", with the note after it when asked for. */
export function LegLine({ leg, withNote = false }: { leg: StrategyLeg; withNote?: boolean }) {
  const { t } = useTranslation('options');
  return (
    <span>
      {/* Isolated parts: "CALL – Strike…" would otherwise run left to right in Hebrew. */}
      <bdi className={cx('font-medium', leg.side === 'BUY' ? 'text-gain' : 'text-red-700')}>
        {leg.quantity} × {t(`side.${leg.side}`)} {t(`type.${leg.type}`)}
      </bdi>
      {withNote && leg.note && (
        <>
          {' – '}
          {/* Isolated, but in the app's direction: a Hebrew note may start with "Strike". */}
          <span className="text-slate-700 [unicode-bidi:isolate]">{leg.note}</span>
        </>
      )}
    </span>
  );
}

/** The owner's own strategy: direction, explanation and legs. `showNotes` adds the execution notes (the page has an editor for them). */
export function OwnStrategyAbout({ strategy, showNotes = false }: { strategy: OptionStrategy; showNotes?: boolean }) {
  const { t } = useTranslation('options');
  const text = useCatalogText();
  const { direction, summary, legs } = strategy;
  const Glyph = direction ? BIAS_STYLE[direction].icon : null;
  const heading = 'mb-1 text-sm font-semibold text-slate-800';
  const empty = !direction && !summary && !legs.length && !(showNotes && strategy.notes);
  if (empty) return <p className="text-sm text-slate-600">{t('strategies.detail.noDetails')}</p>;
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="strategy-own-about">
      {direction && Glyph && (
        <div>
          <Tag className={BIAS_STYLE[direction].chip}>
            <Glyph className="size-3.5" aria-hidden="true" />
            {text.bias(direction)}
          </Tag>
        </div>
      )}
      {summary && <p className="text-sm break-words whitespace-pre-line text-slate-800">{summary}</p>}
      {legs.length > 0 && (
        <section>
          <h3 className={heading}>{t('strategies.detail.legs')}</h3>
          <ul className="flex flex-col gap-1 text-sm break-words">
            {legs.map((l, i) => (
              <li key={i}>
                <LegLine leg={l} withNote />
              </li>
            ))}
          </ul>
        </section>
      )}
      {showNotes && strategy.notes && (
        <section>
          <h3 className={heading}>{t('strategies.fields.execution')}</h3>
          <p className="text-sm break-words whitespace-pre-line text-slate-800">{strategy.notes}</p>
        </section>
      )}
    </div>
  );
}

/** Tags, summary, legs and payoff diagram of a catalogue strategy. */
export function CatalogAbout({ entry, name }: { entry: CatalogStrategy; name: string }) {
  const { t } = useTranslation('options');
  const text = useCatalogText();
  const curve = useMemo(() => payoffCurve(entry), [entry]);
  const risks = riskKeys(entry);
  const summary = text.summary(entry.key);
  const legs = text.legs(entry.key);
  const BiasGlyph = BIAS_STYLE[entry.bias].icon;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-3 lg:grid-cols-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2 lg:col-span-2">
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
        <Tag className="border-line bg-slate-50 text-slate-600">
          {text.level(entry.level)} · {text.group(entry.group)}
        </Tag>
        <span className="text-xs text-slate-500">{t('strategies.detail.builtIn')}</span>
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        {summary && <p className="text-sm whitespace-pre-line text-slate-800">{summary}</p>}
        {legs && (
          <p className="text-sm text-slate-700">
            <span className="font-medium">{t('strategies.detail.legs')}: </span>
            {legs}
          </p>
        )}
        <WorkedExample entry={entry} breakevens={curve?.breakevens ?? null} />
      </div>
      {curve ? (
        <PayoffDiagram entry={entry} curve={curve} name={name} riskText={risks.map((r) => text.risk(r)).join(', ')} />
      ) : (
        <Alert kind="info">{t('strategies.diagram.multiExpiry')}</Alert>
      )}
    </div>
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
          <thead className="border-b border-line">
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
