// Which columns a DataTable shows. A table is "compact" when its own container is narrower than
// COMPACT_MAX_WIDTH (half a laptop screen, a tablet); each column declares whether it is shown
// there by default. The owner's choices are stored per table and per mode as overrides of those
// defaults, so a column added later still follows its default. The first on-screen column is the
// row's identity and is always shown. Pure functions, unit tested.

export type TableMode = 'compact' | 'wide';

/** Container width (px) below which a table is compact. */
export const COMPACT_MAX_WIDTH = 1100;

export function tableMode(width: number): TableMode {
  return width < COMPACT_MAX_WIDTH ? 'compact' : 'wide';
}

/** Column id → shown (true) / hidden (false), only where it differs from the default. */
export type ColumnOverrides = Record<string, boolean>;

export interface SavedColumnChoices {
  compact?: ColumnOverrides;
  wide?: ColumnOverrides;
}

export interface ColumnVisibilityMeta {
  id: string;
  /** Default in compact mode; wide mode shows every column by default. */
  compact?: 'show' | 'hide';
  /** Hidden by default in both modes; the owner can still show it from the chooser. */
  defaultHidden?: boolean;
  /** Exported to Excel only, never on screen (e.g. ticker and name merged into one screen column). */
  exportOnly?: boolean;
}

/** Columns that can appear on screen, in order. */
export function screenColumns<C extends ColumnVisibilityMeta>(columns: readonly C[]): C[] {
  return columns.filter((c) => !c.exportOnly);
}

/** The identity column (the first on-screen one); it cannot be hidden. */
export function lockedColumnId(columns: readonly ColumnVisibilityMeta[]): string | undefined {
  return columns.find((c) => !c.exportOnly)?.id;
}

export function defaultVisible(column: ColumnVisibilityMeta, mode: TableMode): boolean {
  if (column.exportOnly || column.defaultHidden) return false;
  return mode === 'wide' || column.compact !== 'hide';
}

/** Ids of the columns shown in `mode`, given the saved overrides (unknown ids are ignored). */
export function visibleColumnIds(columns: readonly ColumnVisibilityMeta[], mode: TableMode, overrides: ColumnOverrides | undefined): Set<string> {
  const locked = lockedColumnId(columns);
  const ids = new Set<string>();
  for (const c of columns) {
    if (c.exportOnly) continue;
    const own = overrides && Object.prototype.hasOwnProperty.call(overrides, c.id) ? overrides[c.id] : undefined;
    const shown = c.id === locked || (typeof own === 'boolean' ? own : defaultVisible(c, mode));
    if (shown) ids.add(c.id);
  }
  return ids;
}

/**
 * New overrides after the owner shows or hides a column. A choice equal to the default is
 * dropped (so "restore default" is simply an empty object); the identity column never changes.
 */
export function setColumnVisible(
  columns: readonly ColumnVisibilityMeta[],
  mode: TableMode,
  overrides: ColumnOverrides | undefined,
  id: string,
  visible: boolean,
): ColumnOverrides {
  const next: ColumnOverrides = { ...(overrides ?? {}) };
  const col = columns.find((c) => c.id === id);
  if (!col || col.exportOnly || id === lockedColumnId(columns)) return next;
  if (defaultVisible(col, mode) === visible) delete next[id];
  else next[id] = visible;
  return next;
}

/** True when the overrides change nothing (the "restore default" link is then disabled). */
export function isDefaultChoice(columns: readonly ColumnVisibilityMeta[], mode: TableMode, overrides: ColumnOverrides | undefined): boolean {
  if (!overrides) return true;
  const locked = lockedColumnId(columns);
  return !columns.some(
    (c) => !c.exportOnly && c.id !== locked && Object.prototype.hasOwnProperty.call(overrides, c.id) && overrides[c.id] !== defaultVisible(c, mode),
  );
}

/** Row actions: in compact mode one stays visible (the one marked primary, else the first) and the rest go to a menu. */
export interface ActionMeta {
  id?: string;
  primary?: boolean;
  destructive?: boolean;
}

export function splitRowActions<A extends ActionMeta>(actions: readonly A[], mode: TableMode): { inline: A[]; menu: A[] } {
  // Two actions take no more room as icons than one icon and the menu button.
  if (mode === 'wide' || actions.length <= 2) return { inline: [...actions], menu: [] };
  const main = actions.find((a) => a.primary) ?? actions[0]!;
  const rest = actions.filter((a) => a !== main);
  // Destructive actions last.
  const menu = [...rest.filter((a) => !a.destructive), ...rest.filter((a) => a.destructive)];
  return { inline: [main], menu };
}
