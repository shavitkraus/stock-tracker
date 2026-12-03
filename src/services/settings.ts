// Settings are JSON values keyed by name (spec §4). Not audited: UI preferences change constantly.
import type { SqlRunner } from '../db/client';

export async function getSetting<T>(r: SqlRunner, key: string): Promise<T | undefined> {
  const row = (await r.exec('SELECT value FROM settings WHERE key = ?', [key]))[0];
  if (!row) return undefined;
  try {
    return JSON.parse(String(row.value)) as T;
  } catch {
    // Values written by the M0 diagnostics page were plain strings.
    return String(row.value) as T;
  }
}

export async function setSetting(r: SqlRunner, key: string, value: unknown, now: string): Promise<void> {
  await r.exec(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, JSON.stringify(value), now],
  );
}

export async function deleteSetting(r: SqlRunner, key: string): Promise<void> {
  await r.exec('DELETE FROM settings WHERE key = ?', [key]);
}
