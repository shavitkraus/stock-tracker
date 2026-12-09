// Texts and styles of the strategy catalogue. Texts come from the strategyCatalog namespace; while
// one is missing, levels, groups and risk tags fall back to a readable form of their key, and the
// summary and legs to nothing.
import { Activity, Coins, MoveHorizontal, TrendingDown, TrendingUp, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { StrategyBias, StrategyLevel } from '../../../domain/strategyCatalog';
import { cx } from '../../components/ui';

/** "creditSpreads" → "Credit spreads", "NOVICE" → "Novice". */
export function humanizeKey(key: string): string {
  const words = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type RiskKey = 'limitedProfit' | 'largeProfit' | 'unlimitedProfit' | 'limitedLoss' | 'largeLoss' | 'unlimitedLoss';

export function useCatalogText() {
  const { t } = useTranslation('strategyCatalog');
  const text = (key: string) => t(key, { defaultValue: '' });
  return {
    level: (l: StrategyLevel) => text(`level.${l}`) || humanizeKey(l),
    group: (g: string) => text(`group.${g}`) || humanizeKey(g),
    bias: (b: StrategyBias) => text(`bias.${b}`) || humanizeKey(b),
    risk: (r: RiskKey) => text(`risk.${r}`) || humanizeKey(r),
    summary: (key: string) => text(`strategy.${key}.summary`),
    legs: (key: string) => text(`strategy.${key}.legs`),
  };
}

/** Bullish green, bearish red, neutral slate, volatility purple, income blue; each with its own icon. */
export const BIAS_STYLE: Record<StrategyBias, { text: string; chip: string; icon: LucideIcon }> = {
  BULLISH: { text: 'text-gain', chip: 'border-emerald-300 bg-emerald-50 text-emerald-800', icon: TrendingUp },
  BEARISH: { text: 'text-red-700', chip: 'border-red-300 bg-red-50 text-red-800', icon: TrendingDown },
  NEUTRAL: { text: 'text-slate-600', chip: 'border-slate-300 bg-slate-50 text-slate-700', icon: MoveHorizontal },
  VOLATILITY: { text: 'text-purple-700', chip: 'border-purple-300 bg-purple-50 text-purple-800', icon: Activity },
  INCOME: { text: 'text-petrol-700', chip: 'border-petrol-300 bg-petrol-50 text-petrol-800', icon: Coins },
};

/** The bias icon with its name for screen readers (and as a tooltip). */
export function BiasIcon({ bias, label, className }: { bias: StrategyBias; label: string; className?: string }) {
  const Icon = BIAS_STYLE[bias].icon;
  return (
    <span className={cx('inline-flex shrink-0', BIAS_STYLE[bias].text, className)} title={label || undefined}>
      <Icon className="size-4" aria-hidden="true" />
      {label && <span className="sr-only">{label}</span>}
    </span>
  );
}

/** A small tag (bias or risk). */
export function Tag({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cx('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium', className)}>{children}</span>;
}
