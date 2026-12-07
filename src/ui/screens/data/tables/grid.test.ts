import { describe, expect, it } from 'vitest';
import {
  buildFilters,
  editPayload,
  EMPTY_PREFS,
  isDateColumn,
  moveColumn,
  newFilter,
  normalizePrefs,
  orderedColumns,
  rangeInputType,
  setHidden,
  toggleSort,
  validSort,
  visibleColumns,
  type ColumnPrefs,
} from './grid';

const COLS = ['id', 'name', 'price', 'trade_date'];

describe('Data area filters', () => {
  it('sends only complete filters on known columns', () => {
    const drafts = [
      newFilter(1, 'name', 'contains', 'App'),
      newFilter(2, 'name', 'equals', ''), // still typing
      { ...newFilter(3, 'price', 'range'), min: ' 10 ', max: '' },
      { ...newFilter(4, 'trade_date', 'range'), min: '', max: '' }, // neither end
      newFilter(5, 'gone', 'contains', 'x'), // column dropped from the table
      newFilter(6, 'trade_date', 'isNull'),
      newFilter(7, 'id', 'notNull'),
      newFilter(8, 'id', 'equals', '0'),
    ];
    expect(buildFilters(drafts, COLS)).toEqual([
      { column: 'name', op: 'contains', value: 'App' },
      { column: 'price', op: 'range', min: '10', max: null },
      { column: 'trade_date', op: 'isNull' },
      { column: 'id', op: 'notNull' },
      { column: 'id', op: 'equals', value: '0' },
    ]);
  });

  it('picks the range input by column type and name', () => {
    expect(rangeInputType({ name: 'price', type: 'REAL' })).toBe('number');
    expect(rangeInputType({ name: 'trade_date', type: 'TEXT' })).toBe('date');
    expect(rangeInputType({ name: 'created_at', type: 'TEXT' })).toBe('date');
    expect(rangeInputType({ name: 'notes', type: 'TEXT' })).toBe('text');
    expect(isDateColumn('ts')).toBe(true);
    expect(isDateColumn('status')).toBe(false);
  });
});

describe('column order and visibility per table', () => {
  it('keeps the remembered order and appends new columns in schema order', () => {
    const prefs: ColumnPrefs = { ...EMPTY_PREFS, order: ['price', 'removed', 'id', 'price'] };
    expect(orderedColumns(COLS, prefs)).toEqual(['price', 'id', 'name', 'trade_date']);
  });

  it('moves a column one place and stops at the ends', () => {
    let p = moveColumn(COLS, EMPTY_PREFS, 'price', -1);
    expect(orderedColumns(COLS, p)).toEqual(['id', 'price', 'name', 'trade_date']);
    p = moveColumn(COLS, p, 'id', -1);
    expect(orderedColumns(COLS, p)).toEqual(['id', 'price', 'name', 'trade_date']);
    p = moveColumn(COLS, p, 'trade_date', 1);
    expect(orderedColumns(COLS, p)).toEqual(['id', 'price', 'name', 'trade_date']);
  });

  it('hides and shows columns, never leaving the grid empty', () => {
    let p = setHidden(EMPTY_PREFS, 'name', true);
    p = setHidden(p, 'price', true);
    expect(visibleColumns(COLS, p)).toEqual(['id', 'trade_date']);
    p = setHidden(p, 'name', false);
    expect(visibleColumns(COLS, p)).toEqual(['id', 'name', 'trade_date']);
    const all = COLS.reduce((acc, c) => setHidden(acc, c, true), EMPTY_PREFS);
    expect(visibleColumns(COLS, all)).toEqual(['id']);
  });

  it('reads stored preferences defensively', () => {
    expect(normalizePrefs(null)).toEqual(EMPTY_PREFS);
    expect(normalizePrefs('junk')).toEqual(EMPTY_PREFS);
    expect(
      normalizePrefs({ order: ['a', 1, 'b'], hidden: 'x', sort: [{ column: 'a', dir: 'desc' }, { column: 'b' }, { dir: 'asc' }, 5] }),
    ).toEqual({ order: ['a', 'b'], hidden: [], sort: [{ column: 'a', dir: 'desc' }, { column: 'b', dir: 'asc' }] });
  });
});

describe('edit form payload', () => {
  const original = { name: 'A', notes: '', price: '10' };
  it('sends only changed columns in an edit; emptied means NULL', () => {
    expect(editPayload('edit', ['name', 'notes', 'price'], { name: 'A', notes: 'x', price: '' }, original)).toEqual({ notes: 'x', price: '' });
    expect(editPayload('edit', ['name'], original, original)).toEqual({});
  });
  it('sends only filled columns in an add, so defaults apply', () => {
    expect(editPayload('add', ['name', 'notes', 'price'], { name: 'B', notes: '', price: '5' }, original)).toEqual({ name: 'B', price: '5' });
  });
});

describe('multi-column sort', () => {
  it('plain click cycles one column: ascending, descending, default', () => {
    let s = toggleSort([], 'name', false);
    expect(s).toEqual([{ column: 'name', dir: 'asc' }]);
    s = toggleSort(s, 'name', false);
    expect(s).toEqual([{ column: 'name', dir: 'desc' }]);
    expect(toggleSort(s, 'name', false)).toEqual([]);
  });

  it('plain click on another column replaces a multi sort', () => {
    const s = [
      { column: 'name', dir: 'asc' as const },
      { column: 'price', dir: 'desc' as const },
    ];
    expect(toggleSort(s, 'price', false)).toEqual([{ column: 'price', dir: 'asc' }]);
  });

  it('shift+click adds a key, flips it in place, then removes it', () => {
    let s = toggleSort([{ column: 'name', dir: 'asc' }], 'price', true);
    expect(s).toEqual([
      { column: 'name', dir: 'asc' },
      { column: 'price', dir: 'asc' },
    ]);
    s = toggleSort(s, 'name', true);
    expect(s).toEqual([
      { column: 'name', dir: 'desc' },
      { column: 'price', dir: 'asc' },
    ]);
    s = toggleSort(s, 'name', true);
    expect(s).toEqual([{ column: 'price', dir: 'asc' }]);
  });

  it('drops remembered sort keys of removed columns and duplicates', () => {
    expect(
      validSort(
        [
          { column: 'gone', dir: 'asc' },
          { column: 'id', dir: 'desc' },
          { column: 'id', dir: 'asc' },
        ],
        COLS,
      ),
    ).toEqual([{ column: 'id', dir: 'desc' }]);
  });
});
