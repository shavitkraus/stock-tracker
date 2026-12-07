// Pure text helpers of the SQL console editor.

/** A name as it can be typed in SQL: bare when it is a plain identifier, else in double quotes. */
export function sqlIdent(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

/**
 * Inserts text at the selection (replacing it). Adds a space before when the previous character
 * is a word character, so clicking several names in a row keeps them apart. Returns the new value
 * and the caret position after the insert.
 */
export function insertText(value: string, start: number, end: number, text: string): { value: string; caret: number } {
  const s = Math.max(0, Math.min(start, value.length));
  const e = Math.max(s, Math.min(end, value.length));
  const before = value.slice(0, s);
  const sep = /[\w"')]$/.test(before) ? ' ' : '';
  const inserted = sep + text;
  return { value: before + inserted + value.slice(e), caret: s + inserted.length };
}

/** What Ctrl+Enter runs: the selected text when there is a non-blank selection, else everything. */
export function statementToRun(value: string, start: number, end: number): string {
  const selected = end > start ? value.slice(start, end) : '';
  return selected.trim() ? selected : value;
}

/**
 * Tab keyboard pattern: ArrowRight / ArrowLeft move (flipped in RTL, wrapping), Home / End jump to
 * the ends. Null for any other key.
 */
export function nextTabIndex(current: number, count: number, key: string, rtl: boolean): number | null {
  const step = key === 'ArrowRight' ? (rtl ? -1 : 1) : key === 'ArrowLeft' ? (rtl ? 1 : -1) : 0;
  if (step) return (current + step + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** Ctrl+Enter (Windows, Linux) or Cmd+Enter (Mac). */
export function isRunShortcut(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey?: boolean; shiftKey?: boolean }): boolean {
  return e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.altKey;
}
