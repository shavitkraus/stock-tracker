import { describe, expect, it } from 'vitest';
import { STRATEGY_CATALOG, STRATEGY_LEVELS, type CatalogStrategy } from '../../../domain/strategyCatalog';
import type { OptionStrategy } from '../../../domain/types';
import { strategyRows } from './optionRows';
import {
  buildStrategyList,
  catalogEntryOf,
  defaultStrategyListFilters,
  groupOrder,
  groupToggleIds,
  legQuantity,
  strategyChoices,
  type StrategyListFilters,
} from './strategyList';

// One row per catalogue entry (ids 1…n), the first one hidden, plus the owner's own strategies.
const catalogRows: OptionStrategy[] = STRATEGY_CATALOG.map((c, i) => ({
  id: i + 1,
  name: c.name,
  notes: null,
  catalogKey: c.key, direction: null, summary: null, legs: [],
  visible: i !== 0,
}));
const zeta: OptionStrategy = { id: 1001, name: 'zeta mine', notes: 'rolls puts monthly', catalogKey: null, direction: null, summary: null, legs: [], visible: true };
const alpha: OptionStrategy = { id: 1002, name: 'Alpha mine', notes: null, catalogKey: null, direction: null, summary: null, legs: [], visible: true };
const hiddenMine: OptionStrategy = { id: 1003, name: 'Old idea', notes: null, catalogKey: null, direction: null, summary: null, legs: [], visible: false };
// A key no longer in the catalogue counts as the owner's own.
const orphan: OptionStrategy = { id: 1004, name: 'Gone', notes: null, catalogKey: 'no-longer-in-catalogue', direction: null, summary: null, legs: [], visible: true };
const all = [...catalogRows, zeta, alpha, hiddenMine, orphan];
const rows = strategyRows(all, [], new Map(), '2026-12-05');
const f = (p: Partial<StrategyListFilters> = {}): StrategyListFilters => ({ ...defaultStrategyListFilters(), ...p });

const ids = (m: ReturnType<typeof buildStrategyList>) => [
  ...m.levels.flatMap((l) => l.groups.flatMap((g) => g.items.map((i) => i.row.strategy.id))),
  ...m.custom.map((i) => i.row.strategy.id),
];

describe('groupOrder', () => {
  it('follows the catalogue order for groups not declared in STRATEGY_GROUPS, each once', () => {
    const fake = [
      { key: 'a', level: 'NOVICE', group: 'zz-second' },
      { key: 'b', level: 'NOVICE', group: 'zz-first' },
      { key: 'c', level: 'NOVICE', group: 'zz-second' },
      { key: 'd', level: 'EXPERT', group: 'zz-other' },
    ] as unknown as CatalogStrategy[];
    const order = groupOrder('NOVICE', fake);
    expect(order.slice(-2)).toEqual(['zz-second', 'zz-first']);
    expect(order).not.toContain('zz-other');
  });

  it('covers every group of the real catalogue exactly once', () => {
    for (const level of STRATEGY_LEVELS) {
      const order = groupOrder(level);
      expect(new Set(order).size).toBe(order.length);
      for (const c of STRATEGY_CATALOG.filter((x) => x.level === level)) expect(order).toContain(c.group);
    }
  });
});

describe('buildStrategyList', () => {
  it('groups by level and group in order, then the owner\'s own by name; hidden ones are left out and counted', () => {
    const m = buildStrategyList(rows, f());
    // Levels in STRATEGY_LEVELS order, groups in groupOrder, items in catalogue order.
    const levelIdx = m.levels.map((l) => STRATEGY_LEVELS.indexOf(l.level));
    expect(levelIdx).toEqual([...levelIdx].sort((a, b) => a - b));
    for (const l of m.levels) {
      const order = groupOrder(l.level);
      const gi = l.groups.map((g) => order.indexOf(g.group));
      expect(gi).toEqual([...gi].sort((a, b) => a - b));
      for (const g of l.groups) {
        const ci = g.items.map((i) => STRATEGY_CATALOG.findIndex((c) => c.key === i.entry!.key));
        expect(ci).toEqual([...ci].sort((a, b) => a - b));
        for (const i of g.items) expect(i.entry).toMatchObject({ level: l.level, group: g.group });
      }
    }
    // Every visible catalogue entry exactly once; the hidden one (id 1) out.
    const shownIds = ids(m);
    expect(new Set(shownIds).size).toBe(shownIds.length);
    expect(shownIds).not.toContain(1);
    expect(shownIds).not.toContain(hiddenMine.id);
    expect(m.custom.map((i) => i.row.strategy.name)).toEqual(['Alpha mine', 'Gone', 'zeta mine']);
    expect(m.hiddenOut).toBe(2);
    expect(m.shown).toBe(STRATEGY_CATALOG.length - 1 + 3);
  });

  it('shows hidden ones too on request', () => {
    const m = buildStrategyList(rows, f({ showHidden: true }));
    expect(m.shown).toBe(all.length);
    expect(m.hiddenOut).toBe(0);
    expect(ids(m)).toContain(1);
    expect(m.custom.map((i) => i.row.strategy.id)).toContain(hiddenMine.id);
  });

  it('filters by level: a level shows only its catalogue entries; "custom" only the owner\'s own', () => {
    const level = STRATEGY_CATALOG[0]!.level;
    const m = buildStrategyList(rows, f({ level, showHidden: true }));
    expect(m.levels.map((l) => l.level)).toEqual([level]);
    expect(m.custom).toEqual([]);
    expect(m.shown).toBe(STRATEGY_CATALOG.filter((c) => c.level === level).length);
    const custom = buildStrategyList(rows, f({ level: 'CUSTOM' }));
    expect(custom.levels).toEqual([]);
    expect(custom.custom.map((i) => i.row.strategy.id)).toEqual([alpha.id, orphan.id, zeta.id]);
  });

  it('filters by bias, leaving out the owner\'s own (they have none)', () => {
    const bias = STRATEGY_CATALOG[0]!.bias;
    const m = buildStrategyList(rows, f({ bias, showHidden: true }));
    expect(m.custom).toEqual([]);
    expect(m.shown).toBe(STRATEGY_CATALOG.filter((c) => c.bias === bias).length);
    for (const l of m.levels) for (const g of l.groups) for (const i of g.items) expect(i.entry!.bias).toBe(bias);
  });

  it('searches names and notes, ignoring case', () => {
    const name = STRATEGY_CATALOG[1]!.name;
    const byName = buildStrategyList(rows, f({ search: `  ${name.toUpperCase()} ` }));
    expect(ids(byName)).toContain(2);
    expect(buildStrategyList(rows, f({ search: 'PUTS MONTH' })).custom.map((i) => i.row.strategy.id)).toEqual([zeta.id]);
    const none = buildStrategyList(rows, f({ search: 'no such strategy at all' }));
    expect(none.shown).toBe(0);
    expect(none.levels).toEqual([]);
  });

  it('keeps strategies hidden during the visit in place, marked by their visible flag', () => {
    const m = buildStrategyList(rows, f(), { keep: new Set([1, hiddenMine.id]) });
    expect(ids(m)).toContain(1);
    expect(m.custom.map((i) => i.row.strategy.id)).toContain(hiddenMine.id);
    expect(m.hiddenOut).toBe(0);
    const item = m.levels.flatMap((l) => l.groups.flatMap((g) => g.items)).find((i) => i.row.strategy.id === 1)!;
    expect(item.row.strategy.visible).toBe(false);
    // Keeping does not bypass the other filters.
    expect(ids(buildStrategyList(rows, f({ search: 'zeta' }), { keep: new Set([1]) }))).toEqual([zeta.id]);
  });

  it('searches the translated level, group and outlook labels too', () => {
    const target = STRATEGY_CATALOG[1]!;
    const labels = (e: CatalogStrategy) => (e.key === target.key ? ['תווית מיוחדת'] : ['other']);
    expect(ids(buildStrategyList(rows, f({ search: 'מיוחדת' }), { labels }))).toEqual([2]);
    expect(buildStrategyList(rows, f({ search: 'מיוחדת' })).shown).toBe(0);
  });

  it('finds the catalogue entry of a row', () => {
    expect(catalogEntryOf(catalogRows[0]!)?.key).toBe(STRATEGY_CATALOG[0]!.key);
    expect(catalogEntryOf(alpha)).toBeNull();
    expect(catalogEntryOf(orphan)).toBeNull();
  });
});

describe('groupToggleIds', () => {
  it('lists only the items not already in the wanted state', () => {
    const m = buildStrategyList(rows, f({ level: 'CUSTOM', showHidden: true }));
    expect(groupToggleIds(m.custom, true)).toEqual([hiddenMine.id]);
    expect(groupToggleIds(m.custom, false)).toEqual([alpha.id, orphan.id, zeta.id]);
  });
});

describe('strategyChoices', () => {
  it('lists visible strategies, the owner\'s own first by name, then the catalogue by level', () => {
    const c = strategyChoices(all, null);
    expect(c.custom.map((x) => x.name)).toEqual(['Alpha mine', 'Gone', 'zeta mine']);
    const levelIdx = c.levels.map((l) => STRATEGY_LEVELS.indexOf(l.level));
    expect(levelIdx).toEqual([...levelIdx].sort((a, b) => a - b));
    const listed = c.levels.flatMap((l) => l.choices.map((x) => x.id));
    expect(listed).not.toContain(1);
    expect(listed).toHaveLength(STRATEGY_CATALOG.length - 1);
    expect(c.levels.flatMap((l) => l.choices).every((x) => !x.hidden)).toBe(true);
    // Within a level: by group order, then catalogue order.
    for (const l of c.levels) {
      const order = groupOrder(l.level);
      const keys = l.choices.map((x) => STRATEGY_CATALOG[x.id - 1]!);
      const rank = keys.map((k) => order.indexOf(k.group) * 10_000 + STRATEGY_CATALOG.indexOf(k));
      expect(rank).toEqual([...rank].sort((a, b) => a - b));
    }
  });

  it('keeps the current strategy even when hidden, marked as hidden', () => {
    const c = strategyChoices(all, 1);
    const level = c.levels.find((l) => l.level === STRATEGY_CATALOG[0]!.level)!;
    expect(level.choices.find((x) => x.id === 1)).toEqual({ id: 1, name: STRATEGY_CATALOG[0]!.name, hidden: true });
    expect(strategyChoices(all, hiddenMine.id).custom.find((x) => x.id === hiddenMine.id)?.hidden).toBe(true);
  });
});

describe('own strategy details', () => {
  const bear: OptionStrategy = { ...zeta, id: 2001, name: 'Bear mine', direction: 'BEARISH', summary: 'expects a drop', legs: [{ side: 'BUY', type: 'PUT', quantity: 1, note: 'weekly' }] };
  const own = strategyRows([bear, alpha], [], new Map(), '2026-12-05');

  it('filters by the direction given; without one a bias filter leaves the strategy out', () => {
    expect(ids(buildStrategyList(own, f({ bias: 'BEARISH' })))).toEqual([2001]);
    expect(ids(buildStrategyList(own, f({ bias: 'BULLISH' })))).toEqual([]);
  });

  it('searches the explanation and the leg notes', () => {
    expect(ids(buildStrategyList(own, f({ search: 'DROP' })))).toEqual([2001]);
    expect(ids(buildStrategyList(own, f({ search: 'weekly' })))).toEqual([2001]);
  });

  it('takes only positive whole leg quantities', () => {
    expect(['2', ' 10 ', '0', '-1', '1.5', '', 'x'].map(legQuantity)).toEqual([2, 10, null, null, null, null, null]);
  });
});
