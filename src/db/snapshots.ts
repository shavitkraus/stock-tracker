// Names of the automatic database snapshots kept inside OPFS (spec §13.5): last 5 kept.
//
// The name carries everything the list needs (time, reason, size in bytes), so listing the
// snapshots never has to read them.

export const SNAPSHOT_PREFIX = '/snapshots/';
export const SNAPSHOTS_KEPT = 5;

/** Reasons whose newest snapshot is never evicted by newer snapshots of other reasons. */
export const PROTECTED_REASONS = ['pre-restore', 'pre-migration'] as const;

/** `/snapshots/<ISO time with - for : and .>_<reason>_<size>.sqlite`; sorts by time. */
export function snapshotName(at: Date, reason: string, sizeBytes: number): string {
  const stamp = at.toISOString().replace(/[:.]/g, '-');
  const safeReason = reason.replace(/[^a-zA-Z0-9-]/g, '-') || 'manual';
  return `${SNAPSHOT_PREFIX}${stamp}_${safeReason}_${Math.max(0, Math.floor(sizeBytes))}.sqlite`;
}

export interface ParsedSnapshotName {
  name: string;
  createdAt: string;
  reason: string;
  sizeBytes: number;
}

export function parseSnapshotName(name: string): ParsedSnapshotName {
  const m = /^\/snapshots\/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z_([a-zA-Z0-9-]+?)(?:_(\d+))?\.sqlite$/.exec(name);
  if (!m) return { name, createdAt: '', reason: '', sizeBytes: 0 };
  return { name, createdAt: `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`, reason: m[6]!, sizeBytes: m[7] ? Number(m[7]) : 0 };
}

/**
 * Which snapshots to delete so that at most SNAPSHOTS_KEPT remain: the oldest first, but never the
 * newest "pre-restore" nor the newest "pre-migration" snapshot (console snapshots cannot push out
 * the copy taken before a restore or an upgrade). `names` in any order.
 */
export function snapshotsToEvict(names: readonly string[], kept: number = SNAPSHOTS_KEPT): string[] {
  const sorted = [...names].sort();
  const keep = new Set<string>();
  for (const reason of PROTECTED_REASONS) {
    const newest = [...sorted].reverse().find((n) => parseSnapshotName(n).reason === reason);
    if (newest) keep.add(newest);
  }
  let excess = sorted.length - kept;
  const evict: string[] = [];
  for (const n of sorted) {
    if (excess <= 0) break;
    if (keep.has(n)) continue;
    evict.push(n);
    excess--;
  }
  return evict;
}
