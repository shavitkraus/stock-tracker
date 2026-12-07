// Pure helpers of the restore preview (spec §13.3): ordering of the per-table counts and the
// label stored in the RESTORE audit row.
import type { RestoreCommitResult, SnapshotInfo } from '../../../../db/protocol';

// ---------------------------------------------------------------- commit outcome

/**
 * Wraps a DbClient so the caller learns whether `restoreCommit` itself resolved. commitRestore
 * (services/backup.ts) replaces the database first and then writes the RESTORE audit row and
 * rebuilds the caches; once the replacement succeeded the data IS replaced, even if a later step
 * throws. Every other member passes through unchanged.
 */
export function trackRestoreCommit<T extends object>(db: T): { db: T; committed: () => RestoreCommitResult | null } {
  let committed: RestoreCommitResult | null = null;
  const proxy = new Proxy(db, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      if (prop === 'restoreCommit') {
        return async (...args: unknown[]) => {
          const r = (await (value as (...a: unknown[]) => Promise<RestoreCommitResult>).apply(target, args)) as RestoreCommitResult;
          committed = r;
          return r;
        };
      }
      return (value as (...a: unknown[]) => unknown).bind(target);
    },
  });
  return { db: proxy, committed: () => committed };
}

export type RestoreOutcome =
  /** Replaced and recorded. */
  | { kind: 'restored'; result: RestoreCommitResult }
  /** Replaced, but a later step (audit row, cache rebuild) failed: show as a warning. */
  | { kind: 'restoredWithWarning'; result: RestoreCommitResult; error: unknown }
  /** Failed before the database was replaced (or the replacement itself failed). */
  | { kind: 'failed'; error: unknown };

/** Classifies a commit attempt: whether the replacement happened decides, not whether anything threw. */
export function restoreOutcome(attempt: { committed: RestoreCommitResult | null; failed: boolean; error?: unknown }): RestoreOutcome {
  if (attempt.committed) {
    return attempt.failed ? { kind: 'restoredWithWarning', result: attempt.committed, error: attempt.error } : { kind: 'restored', result: attempt.committed };
  }
  return { kind: 'failed', error: attempt.failed ? attempt.error : new Error('restore did not complete') };
}

/** After a replacement, data must be reloaded whatever happened next. */
export function mustReloadAfter(outcome: RestoreOutcome): boolean {
  return outcome.kind !== 'failed';
}

/** Tables people care about first, then the rest by name; zero-row tables last. */
const MAIN_TABLES = ['accounts', 'securities', 'transactions', 'options', 'option_strategies', 'watchlist', 'tasks', 'fx_rates', 'settings'];

export interface CountRow {
  table: string;
  count: number;
  /** Rows in the current database, when known. */
  current?: number;
}

export function countRows(counts: Record<string, number>, current?: Record<string, number>): CountRow[] {
  const rank = (t: string) => {
    const i = MAIN_TABLES.indexOf(t);
    return i === -1 ? MAIN_TABLES.length : i;
  };
  return Object.entries(counts)
    .map(([table, count]) => ({ table, count, ...(current && table in current ? { current: current[table] } : {}) }))
    .sort((a, b) => rank(a.table) - rank(b.table) || a.table.localeCompare(b.table));
}

export function totalRows(counts: Record<string, number>): number {
  return Object.values(counts).reduce((s, n) => s + n, 0);
}

/** Source label written to audit_log (after_json.source). */
export function restoreSourceLabel(source: { kind: 'file'; name: string } | { kind: 'snapshot'; snapshot: SnapshotInfo }): string {
  return source.kind === 'file' ? `file:${source.name}` : `snapshot:${source.snapshot.name} (${source.snapshot.reason}, ${source.snapshot.createdAt})`;
}

/** Newest first, for the list. */
export function snapshotsNewestFirst(list: readonly SnapshotInfo[]): SnapshotInfo[] {
  return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** "1.2 MB" style size (decimal units, 1 decimal above KB). */
export function formatBytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)} KB`;
  return `${(n / 1_000_000).toFixed(1)} MB`;
}
