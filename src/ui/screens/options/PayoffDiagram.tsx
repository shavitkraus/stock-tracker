// Payoff diagram of a catalogue strategy: P/L at expiry against the underlying price, green above
// zero and red below, with strikes, breakevens and both axes. Drawn as plain SVG from
// payoffGeometry.ts. For screen readers: a summary in aria-label and a hidden table of key values;
// the best and worst P/L there are over every price from 0 up (not just the range drawn).
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { payoffAtExpiry, type CatalogStrategy, type PayoffCurve } from '../../../domain/strategyCatalog';
import { formatMoney, formatQuantity } from '../../format';
import { boxForWidth, payoffGeometry } from './payoffGeometry';
import { downsideSlope, strategyExtremes } from './strategyRisk';

/** Width of the element in CSS pixels (0 until measured). */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver((entries) => setWidth(entries[0]?.contentRect.width ?? 0));
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  return { ref, width };
}

export function PayoffDiagram({ entry, curve, name, riskText }: { entry: CatalogStrategy; curve: PayoffCurve; name: string; riskText: string }) {
  const { t } = useTranslation('options');
  const uid = useId().replace(/:/g, '');
  const { ref, width: pixels } = useWidth<HTMLElement>();
  const box = boxForWidth(pixels);
  const g = useMemo(() => payoffGeometry(curve, box), [curve, box]);
  const { width, height, pad, font } = g.box;
  const extremes = strategyExtremes(entry);
  const money = (n: number) => formatMoney(n, 'USD');
  const price = (n: number) => formatQuantity(Math.round(n * 100) / 100);
  const unlimited = t('strategies.example.unlimited');
  const maxProfitText = extremes?.maxProfit === null || !extremes ? unlimited : money(extremes.maxProfit);
  const maxLossText = extremes?.maxLoss === null || !extremes ? unlimited : money(extremes.maxLoss);
  const breakevenText = g.breakevens.length ? g.breakevens.map((b) => price(b.price)).join(', ') : t('strategies.diagram.none');
  const aria = t('strategies.diagram.aria', { name, risk: riskText, maxProfit: maxProfitText, maxLoss: maxLossText, breakevens: breakevenText });

  // The curve does not reach a price of 0 while the P/L still changes down there: say where it ends.
  const plAtZero = payoffAtExpiry(entry, 0) ?? 0;
  const cutOff = g.minPrice > 0 && Math.abs(downsideSlope(entry)) > 1e-7;

  // Key values for the hidden table: range ends, the example's price, strikes and breakevens.
  const plAt = (p: number) => payoffAtExpiry(entry, p) ?? 0;
  const rows: { point: string; price: number }[] = [
    ...(cutOff ? [{ point: t('strategies.diagram.pointZero'), price: 0 }] : []),
    { point: t('strategies.diagram.pointLow'), price: g.minPrice },
    ...g.strikes.map((s) => ({ point: t('strategies.diagram.pointStrike', { label: s.label }), price: s.price })),
    ...g.breakevens.map((b) => ({ point: t('strategies.diagram.pointBreakeven'), price: b.price })),
    { point: t('strategies.diagram.pointSpot'), price: entry.spot },
    { point: t('strategies.diagram.pointHigh'), price: g.maxPrice },
  ].sort((a, b) => a.price - b.price);

  const left = pad.left;
  const right = width - pad.right;
  const top = pad.top;
  const bottom = height - pad.bottom;

  return (
    <figure ref={ref} className="flex min-w-0 flex-col gap-1">
      <figcaption className="text-sm font-semibold text-slate-800">{t('strategies.diagram.title')}</figcaption>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full max-w-xl"
        role="img"
        aria-label={aria}
        style={{ direction: 'ltr' }}
        fontSize={font}
        data-testid="payoff-diagram"
      >
        <defs>
          <clipPath id={`${uid}-above`}>
            <rect x={left} y={top} width={right - left} height={Math.max(0, g.zeroY - top)} />
          </clipPath>
          <clipPath id={`${uid}-below`}>
            <rect x={left} y={g.zeroY} width={right - left} height={Math.max(0, bottom - g.zeroY)} />
          </clipPath>
        </defs>

        {/* Grid, y labels (always the best and worst P/L shown) and x labels */}
        {g.yTicks.map((tk) => (
          <line key={`g${tk.value}`} x1={left} x2={right} y1={tk.pos} y2={tk.pos} className="stroke-slate-100" />
        ))}
        {g.yLabels.map((l) => (
          <text
            key={`y${l.value}`}
            x={left - 6}
            y={l.pos}
            textAnchor="end"
            dominantBaseline="middle"
            className={l.extreme ? (l.value < 0 ? 'fill-red-700 font-semibold' : 'fill-emerald-700 font-semibold') : 'fill-slate-600'}
          >
            {formatQuantity(Math.round(l.value))}
          </text>
        ))}
        {g.xTicks.map((tk) => (
          <text key={`x${tk.value}`} x={tk.pos} y={bottom + font + 4} textAnchor="middle" className="fill-slate-600">
            {formatQuantity(tk.value)}
          </text>
        ))}

        {/* Profit (green) and loss (red) areas and curve */}
        <path d={g.area} clipPath={`url(#${uid}-above)`} className="fill-emerald-500/20" />
        <path d={g.area} clipPath={`url(#${uid}-below)`} className="fill-red-500/20" />
        <path d={g.line} clipPath={`url(#${uid}-above)`} className="fill-none stroke-emerald-600" strokeWidth={2.5} />
        <path d={g.line} clipPath={`url(#${uid}-below)`} className="fill-none stroke-red-600" strokeWidth={2.5} />

        {/* Zero line and frame */}
        <line x1={left} x2={right} y1={g.zeroY} y2={g.zeroY} className="stroke-slate-500" strokeWidth={1} />
        <line x1={left} x2={left} y1={top} y2={bottom} className="stroke-slate-300" />
        <line x1={left} x2={right} y1={bottom} y2={bottom} className="stroke-slate-300" />

        {/* Strikes */}
        {g.strikes.map((s, i) => (
          <g key={`s${i}`}>
            <line x1={s.x} x2={s.x} y1={top} y2={bottom} className="stroke-slate-400" strokeDasharray="4 3" />
            <text x={s.x} y={top - 4} textAnchor="middle" className="fill-slate-800 font-semibold">
              {s.label}
            </text>
          </g>
        ))}

        {/* Breakevens: the value sits inside the plot, clear of the x-axis labels */}
        {g.breakevens.map((b, i) => (
          <g key={`b${i}`}>
            <circle cx={b.x} cy={g.zeroY} r={4} className="fill-white stroke-slate-800" strokeWidth={1.5} />
            <text x={b.x} y={b.labelY} textAnchor="middle" className="fill-slate-800" stroke="white" strokeWidth={3} paintOrder="stroke">
              {price(b.price)}
            </text>
          </g>
        ))}

        {/* Axis labels */}
        <text x={(left + right) / 2} y={height - 6} textAnchor="middle" className="fill-slate-700">
          {t('strategies.diagram.axisPrice')}
        </text>
        <text x={font} y={(top + bottom) / 2} textAnchor="middle" transform={`rotate(-90 ${font} ${(top + bottom) / 2})`} className="fill-slate-700">
          {t('strategies.diagram.axisPl')}
        </text>
      </svg>
      {cutOff && (
        <p className="text-xs text-slate-700" data-testid="payoff-cutoff">
          {t('strategies.diagram.cutOff', { pl: `⁦${money(plAtZero)}⁩` /* LTR isolate: keeps the minus sign before the amount in Hebrew */ })}
        </p>
      )}
      <p className="text-xs text-slate-600">{t('strategies.diagram.example', { spot: price(entry.spot) })}</p>
      {/* A table ignores sr-only's 1px box and widens the page on phones: hide its wrapper instead. */}
      <div className="sr-only">
        <table>
          <caption>{t('strategies.diagram.tableCaption')}</caption>
          <thead>
            <tr>
              <th scope="col">{t('strategies.diagram.colPoint')}</th>
              <th scope="col">{t('strategies.diagram.colPrice')}</th>
              <th scope="col">{t('strategies.diagram.colPl')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <th scope="row">{r.point}</th>
                <td>{price(r.price)}</td>
                <td>{money(plAt(r.price))}</td>
              </tr>
            ))}
            <tr>
              <th scope="row">{t('strategies.example.maxProfit')}</th>
              <td />
              <td>{maxProfitText}</td>
            </tr>
            <tr>
              <th scope="row">{t('strategies.example.maxLoss')}</th>
              <td />
              <td>{maxLossText}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </figure>
  );
}
