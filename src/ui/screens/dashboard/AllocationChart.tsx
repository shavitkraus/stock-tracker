// Allocation donut (spec §9.1), labelled by ticker, with a legend list for screen readers and
// narrow screens. Values and percentages shown come from the Decimal allocation; recharts only
// receives numbers to draw the geometry.
import { useTranslation } from 'react-i18next';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip, type PieLabelRenderProps } from 'recharts';
import { Money, Pct } from '../../components/display';
import { Ltr } from '../../components/ui';
import type { Allocation, AllocationSlice } from './allocation';

const PALETTE = ['#2563eb', '#16a34a', '#f59e0b', '#dc2626', '#7c3aed', '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5', '#0d9488', '#a16207'];
const OTHER_COLOR = '#94a3b8';

/** Slices smaller than this get no label on the ring (they stay in the legend). */
const MIN_LABEL_PCT = 4;

export const sliceColor = (s: AllocationSlice, index: number) => (s.isOther ? OTHER_COLOR : PALETTE[index % PALETTE.length]!);

interface Datum {
  key: string;
  label: string;
  value: number;
  slice: AllocationSlice;
  color: string;
}

export function AllocationChart({ allocation }: { allocation: Allocation }) {
  const { t } = useTranslation('dashboard');
  const label = (s: AllocationSlice) => (s.isOther ? t('allocation.other') : s.ticker);
  const data: Datum[] = allocation.slices.map((s, i) => ({
    key: s.key,
    label: label(s),
    value: s.valueUsd.toNumber(),
    slice: s,
    color: sliceColor(s, i),
  }));

  function renderLabel(p: PieLabelRenderProps) {
    const d = p.payload as Datum | undefined;
    if (!d || d.slice.pct.lt(MIN_LABEL_PCT)) return null;
    const cx = Number(p.cx);
    const cy = Number(p.cy);
    const r = Number(p.outerRadius) + 12;
    const angle = (-Number(p.midAngle ?? 0) * Math.PI) / 180;
    const x = cx + r * Math.cos(angle);
    const y = cy + r * Math.sin(angle);
    return (
      <text x={x} y={y} fill="#334155" fontSize={12} textAnchor={x >= cx ? 'start' : 'end'} dominantBaseline="central" direction="ltr">
        {d.label}
      </text>
    );
  }

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <div className="h-56 w-full min-w-0 sm:w-1/2" aria-hidden="true">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart margin={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Pie
              data={data}
              dataKey="value"
              nameKey="label"
              innerRadius="52%"
              outerRadius="72%"
              paddingAngle={data.length > 1 ? 1 : 0}
              label={renderLabel}
              labelLine={false}
              isAnimationActive={false}
            >
              {data.map((d) => (
                <Cell key={d.key} fill={d.color} />
              ))}
            </Pie>
            <Tooltip
              content={({ active, payload }) => {
                const d = active ? (payload?.[0]?.payload as Datum | undefined) : undefined;
                if (!d) return null;
                return (
                  <div className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs shadow">
                    <div className="font-medium">
                      <Ltr>{d.label}</Ltr>
                    </div>
                    {d.slice.members.length > 0 && (
                      <div className="text-slate-500">
                        <Ltr>{d.slice.members.join(', ')}</Ltr>
                      </div>
                    )}
                    <div>
                      <Money value={d.slice.valueUsd} currency="USD" /> · <Pct value={d.slice.pct} />
                    </div>
                  </div>
                );
              }}
            />
          </PieChart>
        </ResponsiveContainer>
      </div>
      <ul className="flex flex-col gap-1 text-sm sm:w-1/2" aria-label={t('allocation.legend')} data-testid="allocation-legend">
        {data.map((d) => (
          <li key={d.key} className="flex items-center gap-2" title={d.slice.members.join(', ') || undefined}>
            <span className="inline-block size-3 shrink-0 rounded-sm" style={{ backgroundColor: d.color }} aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate font-medium">
              <Ltr>{d.label}</Ltr>
              {d.slice.members.length > 0 && (
                <span className="ms-1 text-xs font-normal text-slate-500">({t('allocation.otherCount', { count: d.slice.members.length })})</span>
              )}
            </span>
            <span className="text-slate-500">
              <Money value={d.slice.valueUsd} currency="USD" />
            </span>
            <span className="w-16 text-end">
              <Pct value={d.slice.pct} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
