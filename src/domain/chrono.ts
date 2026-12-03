// Chronological order (spec §8): (date, time, id), a missing time after any time on the same date.

export interface ChronoKey {
  date: string;
  time: string | null;
  /** Tie-breaker within the same date and time. */
  seq: number;
}

export function compareChrono(a: ChronoKey, b: ChronoKey): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.time !== b.time) {
    if (a.time === null) return 1;
    if (b.time === null) return -1;
    return a.time < b.time ? -1 : 1;
  }
  return a.seq - b.seq;
}

export function txKey(tx: { tradeDate: string; tradeTime: string | null; id: number }): ChronoKey {
  return { date: tx.tradeDate, time: tx.tradeTime, seq: tx.id };
}

export function sortChrono<T extends { tradeDate: string; tradeTime: string | null; id: number }>(txs: readonly T[]): T[] {
  return [...txs].sort((a, b) => compareChrono(txKey(a), txKey(b)));
}
