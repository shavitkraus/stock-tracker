import { describe, expect, it } from 'vitest';
import {
  COMPACT_MAX_WIDTH,
  isDefaultChoice,
  lockedColumnId,
  setColumnVisible,
  splitRowActions,
  tableMode,
  visibleColumnIds,
  type ColumnVisibilityMeta,
} from './columnVisibility';

const cols: ColumnVisibilityMeta[] = [
  { id: 'security' },
  { id: 'name', exportOnly: true },
  { id: 'ticker', exportOnly: true },
  { id: 'quantity' },
  { id: 'currency', compact: 'hide' },
  { id: 'notes', compact: 'hide' },
];

const ids = (s: Set<string>) => [...s];

describe('tableMode', () => {
  it('is compact below the threshold', () => {
    expect(tableMode(COMPACT_MAX_WIDTH - 1)).toBe('compact');
    expect(tableMode(COMPACT_MAX_WIDTH)).toBe('wide');
    expect(tableMode(900)).toBe('compact');
  });
});

describe('visibleColumnIds', () => {
  it('uses the per-mode defaults and never shows export-only columns', () => {
    expect(ids(visibleColumnIds(cols, 'compact', undefined))).toEqual(['security', 'quantity']);
    expect(ids(visibleColumnIds(cols, 'wide', undefined))).toEqual(['security', 'quantity', 'currency', 'notes']);
  });

  it('applies saved choices over the defaults and ignores unknown ids', () => {
    expect(ids(visibleColumnIds(cols, 'compact', { currency: true, quantity: false, gone: true }))).toEqual(['security', 'currency']);
    expect(ids(visibleColumnIds(cols, 'wide', { notes: false }))).toEqual(['security', 'quantity', 'currency']);
  });

  it('always shows the identity column', () => {
    expect(lockedColumnId(cols)).toBe('security');
    expect(ids(visibleColumnIds(cols, 'compact', { security: false }))).toContain('security');
  });

  it('hides defaultHidden columns in both modes until the owner shows them', () => {
    const withHidden: ColumnVisibilityMeta[] = [...cols, { id: 'source', defaultHidden: true }];
    expect(ids(visibleColumnIds(withHidden, 'wide', undefined))).not.toContain('source');
    expect(ids(visibleColumnIds(withHidden, 'compact', undefined))).not.toContain('source');
    const shown = setColumnVisible(withHidden, 'wide', undefined, 'source', true);
    expect(shown).toEqual({ source: true });
    expect(ids(visibleColumnIds(withHidden, 'wide', shown))).toContain('source');
    expect(isDefaultChoice(withHidden, 'wide', { source: false })).toBe(true);
  });

  it('ignores non-boolean saved values', () => {
    expect(ids(visibleColumnIds(cols, 'compact', { currency: 'yes' as unknown as boolean }))).toEqual(['security', 'quantity']);
  });
});

describe('setColumnVisible', () => {
  it('stores only differences from the default', () => {
    const shown = setColumnVisible(cols, 'compact', undefined, 'currency', true);
    expect(shown).toEqual({ currency: true });
    expect(setColumnVisible(cols, 'compact', shown, 'currency', false)).toEqual({});
    expect(setColumnVisible(cols, 'wide', {}, 'notes', false)).toEqual({ notes: false });
  });

  it('does not change the identity column or unknown columns', () => {
    expect(setColumnVisible(cols, 'compact', {}, 'security', false)).toEqual({});
    expect(setColumnVisible(cols, 'compact', {}, 'ticker', true)).toEqual({});
    expect(setColumnVisible(cols, 'compact', {}, 'nope', true)).toEqual({});
  });
});

describe('isDefaultChoice', () => {
  it('detects whether anything differs from the defaults', () => {
    expect(isDefaultChoice(cols, 'compact', undefined)).toBe(true);
    expect(isDefaultChoice(cols, 'compact', { currency: false, gone: true })).toBe(true);
    expect(isDefaultChoice(cols, 'compact', { currency: true })).toBe(false);
  });
});

describe('splitRowActions', () => {
  const edit = { id: 'edit', primary: true };
  const del = { id: 'delete', destructive: true };
  const task = { id: 'task' };
  const close = { id: 'close' };

  it('shows every action in wide mode and when there are two or fewer', () => {
    expect(splitRowActions([close, edit, del], 'wide')).toEqual({ inline: [close, edit, del], menu: [] });
    expect(splitRowActions([edit, del], 'compact')).toEqual({ inline: [edit, del], menu: [] });
  });

  it('keeps the primary action and moves the rest to the menu, destructive last', () => {
    expect(splitRowActions([close, del, edit, task], 'compact')).toEqual({ inline: [edit], menu: [close, task, del] });
  });

  it('keeps the first action without a primary one', () => {
    expect(splitRowActions([task, close, del], 'compact')).toEqual({ inline: [task], menu: [close, del] });
  });
});
