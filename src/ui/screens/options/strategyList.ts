// Strategies list model (owner request, 2026-12-05): catalogue strategies grouped by level and
// group, then the owner's own strategies; filters by text, level, bias and visibility. Also the
// grouped strategy list of the option form. Pure, so it is tested without the UI.
import { catalogByKey, STRATEGY_CATALOG, STRATEGY_GROUPS, STRATEGY_LEVELS, type CatalogStrategy, type StrategyBias, type StrategyLevel } from '../../../domain/strategyCatalog';
import type { OptionStrategy } from '../../../domain/types';
import type { StrategyRow } from './optionRows';

export const STRATEGY_BIASES: readonly StrategyBias[] = ['BULLISH', 'BEARISH', 'NEUTRAL', 'VOLATILITY', 'INCOME'];

/** The catalogue entry of a strategy row, or null for the owner's own (or a key no longer in the catalogue). */
export function catalogEntryOf(s: Pick<OptionStrategy, 'catalogKey'>): CatalogStrategy | null {
  return s.catalogKey === null ? null : (catalogByKey.get(s.catalogKey) ?? null);
}

/** The outlook: the catalogue entry's, or the direction the owner gave their own strategy. */
export function strategyBias(s: Pick<OptionStrategy, 'catalogKey' | 'direction'>): StrategyBias | null {
  return catalogEntryOf(s)?.bias ?? s.direction;
}

/** A leg's quantity as typed: a positive whole number, or null. */
export function legQuantity(text: string): number | null {
  const v = text.trim();
  return /^\d{1,6}$/.test(v) && Number(v) > 0 ? Number(v) : null;
}

/** Group order of a level: STRATEGY_GROUPS, then any group that only appears in the entries, in catalogue order. */
export function groupOrder(level: StrategyLevel, catalog: readonly CatalogStrategy[] = STRATEGY_CATALOG): string[] {
  const declared = STRATEGY_GROUPS[level] ?? [];
  const out = [...declared];
  for (const c of catalog) if (c.level === level && !out.includes(c.group)) out.push(c.group);
  return out;
}

export interface StrategyListFilters {
  /** Name or notes contains (case ignored). */
  search: string;
  /** A level, only the owner's own strategies, or every one. */
  level: 'ALL' | 'CUSTOM' | StrategyLevel;
  /** Own strategies count by their direction; without one, a bias filter leaves them out. */
  bias: 'ALL' | StrategyBias;
  /** Default false: hidden strategies are left out. */
  showHidden: boolean;
}

export function defaultStrategyListFilters(): StrategyListFilters {
  return { search: '', level: 'ALL', bias: 'ALL', showHidden: false };
}

export interface StrategyListItem {
  row: StrategyRow;
  entry: CatalogStrategy | null;
}

export interface StrategyGroupSection {
  group: string;
  items: StrategyListItem[];
}

export interface StrategyLevelSection {
  level: StrategyLevel;
  groups: StrategyGroupSection[];
}

export interface StrategyListModel {
  /** Levels with at least one item, in STRATEGY_LEVELS order. */
  levels: StrategyLevelSection[];
  /** The owner's own strategies, by name. */
  custom: StrategyListItem[];
  /** Items shown after filtering. */
  shown: number;
  /** Strategies left out only because they are hidden. */
  hiddenOut: number;
}

/** Translated labels of an entry (level, group, bias in the current language) that the search also matches. */
export type EntryLabels = (entry: CatalogStrategy) => readonly string[];

export function matchesStrategyFilters(item: StrategyListItem, f: StrategyListFilters, labels?: EntryLabels): boolean {
  const s = item.row.strategy;
  if (f.level === 'CUSTOM' && item.entry) return false;
  if (f.level !== 'ALL' && f.level !== 'CUSTOM' && item.entry?.level !== f.level) return false;
  if (f.bias !== 'ALL' && strategyBias(s) !== f.bias) return false;
  const q = f.search.trim().toLocaleLowerCase();
  if (q) {
    const haystack = [s.name, s.notes ?? '', ...(item.entry ? [] : [s.summary ?? '', ...s.legs.map((l) => l.note ?? '')]), ...(item.entry && labels ? labels(item.entry) : [])];
    if (!haystack.some((h) => h.toLocaleLowerCase().includes(q))) return false;
  }
  return true;
}

const catalogIndex = new Map(STRATEGY_CATALOG.map((c, i) => [c.key, i]));

export interface StrategyListOptions {
  /** Hidden strategies kept in place anyway (hidden during this visit, until the filters change). */
  keep?: ReadonlySet<number>;
  labels?: EntryLabels;
}

export function buildStrategyList(rows: readonly StrategyRow[], f: StrategyListFilters, opts: StrategyListOptions = {}): StrategyListModel {
  const byLevel = new Map<StrategyLevel, Map<string, StrategyListItem[]>>();
  const custom: StrategyListItem[] = [];
  let shown = 0;
  let hiddenOut = 0;
  for (const row of rows) {
    const item: StrategyListItem = { row, entry: catalogEntryOf(row.strategy) };
    if (!matchesStrategyFilters(item, f, opts.labels)) continue;
    if (!item.row.strategy.visible && !f.showHidden && !opts.keep?.has(row.strategy.id)) {
      hiddenOut++;
      continue;
    }
    shown++;
    if (!item.entry) {
      custom.push(item);
      continue;
    }
    const groups = byLevel.get(item.entry.level) ?? new Map<string, StrategyListItem[]>();
    byLevel.set(item.entry.level, groups);
    const list = groups.get(item.entry.group) ?? [];
    list.push(item);
    groups.set(item.entry.group, list);
  }
  const levels: StrategyLevelSection[] = [];
  for (const level of STRATEGY_LEVELS) {
    const groups = byLevel.get(level);
    if (!groups) continue;
    const byCatalog = (a: StrategyListItem, b: StrategyListItem) => catalogIndex.get(a.entry!.key)! - catalogIndex.get(b.entry!.key)!;
    levels.push({
      level,
      groups: groupOrder(level)
        .filter((g) => groups.has(g))
        .map((group) => ({ group, items: groups.get(group)!.sort(byCatalog) })),
    });
  }
  custom.sort((a, b) => a.row.strategy.name.localeCompare(b.row.strategy.name, undefined, { sensitivity: 'base' }));
  return { levels, custom, shown, hiddenOut };
}

/** Ids to change for a "show all" / "hide all" in a group: the items shown that are not already so. */
export function groupToggleIds(items: readonly StrategyListItem[], visible: boolean): number[] {
  return items.filter((i) => i.row.strategy.visible !== visible).map((i) => i.row.strategy.id);
}

// ---------------------------------------------------------------- option form

export interface StrategyChoice {
  id: number;
  name: string;
  /** Hidden, listed only because it is the option's current strategy. */
  hidden: boolean;
}

export interface StrategyChoices {
  /** The owner's own strategies first, by name. */
  custom: StrategyChoice[];
  /** Then the catalogue, by level (group order, then catalogue order). */
  levels: { level: StrategyLevel; choices: StrategyChoice[] }[];
}

/** The option form's strategy list: visible strategies, plus `currentId` even when hidden. */
export function strategyChoices(strategies: readonly OptionStrategy[], currentId: number | null): StrategyChoices {
  const custom: StrategyChoice[] = [];
  const perLevel = new Map<StrategyLevel, { entry: CatalogStrategy; choice: StrategyChoice }[]>();
  for (const s of strategies) {
    if (!s.visible && s.id !== currentId) continue;
    const choice = { id: s.id, name: s.name, hidden: !s.visible };
    const entry = catalogEntryOf(s);
    if (!entry) {
      custom.push(choice);
      continue;
    }
    const list = perLevel.get(entry.level) ?? [];
    list.push({ entry, choice });
    perLevel.set(entry.level, list);
  }
  custom.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const levels: StrategyChoices['levels'] = [];
  for (const level of STRATEGY_LEVELS) {
    const list = perLevel.get(level);
    if (!list) continue;
    const order = groupOrder(level);
    list.sort((a, b) => order.indexOf(a.entry.group) - order.indexOf(b.entry.group) || catalogIndex.get(a.entry.key)! - catalogIndex.get(b.entry.key)!);
    levels.push({ level, choices: list.map((x) => x.choice) });
  }
  return { custom, levels };
}
