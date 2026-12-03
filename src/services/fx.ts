// USD/ILS rate storage and the manual override (spec §5.1).
import { effectiveRate, type EffectiveRate, type ManualOverride, type StoredRate } from '../domain/fx';
import { store6 } from '../domain/money';
import type { SqlRunner } from '../db/client';
import { ValidationError, write, type ServiceEnv } from './core';
import { deleteSetting, getSetting, setSetting } from './settings';

const OVERRIDE_KEY = 'fx.manualOverride';

/** Stores a fetched rate once per (date, source). */
export async function recordRate(r: SqlRunner, rate: Omit<StoredRate, 'source'> & { source: StoredRate['source'] }): Promise<void> {
  await r.exec(
    `INSERT INTO fx_rates (rate_date, rate, source, fetched_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(rate_date, source) DO UPDATE SET rate = excluded.rate, fetched_at = excluded.fetched_at`,
    [rate.rateDate, store6(rate.rate), rate.source, rate.fetchedAt],
  );
}

/** Newest automatic rate: latest publication date, then latest fetch. */
export async function latestAutoRate(r: SqlRunner): Promise<StoredRate | null> {
  const row = (
    await r.exec(
      "SELECT rate, rate_date, source, fetched_at FROM fx_rates WHERE source <> 'MANUAL' ORDER BY rate_date DESC, fetched_at DESC LIMIT 1",
    )
  )[0];
  return row
    ? { rate: Number(row.rate), rateDate: String(row.rate_date), source: row.source as StoredRate['source'], fetchedAt: String(row.fetched_at) }
    : null;
}

export function setManualRate(env: ServiceEnv, rate: number): Promise<void> {
  if (!(rate > 0)) return Promise.reject(new ValidationError([{ path: 'rate', code: 'positive', message: 'Must be greater than zero' }]));
  return write(env, 'APP', (ctx) => setSetting(ctx.tx, OVERRIDE_KEY, { rate: store6(rate), setAt: ctx.now } satisfies ManualOverride, ctx.now));
}

export function clearManualRate(env: ServiceEnv): Promise<void> {
  return write(env, 'APP', (ctx) => deleteSetting(ctx.tx, OVERRIDE_KEY));
}

/** The rate to use now; clears an override that a newer automatic rate has replaced. */
export function getEffectiveRate(env: ServiceEnv): Promise<EffectiveRate | null> {
  return env.db.transaction(async (tx) => {
    const override = (await getSetting<ManualOverride>(tx, OVERRIDE_KEY)) ?? null;
    const result = effectiveRate(await latestAutoRate(tx), override);
    if (result?.overrideExpired) await deleteSetting(tx, OVERRIDE_KEY);
    return result;
  });
}
