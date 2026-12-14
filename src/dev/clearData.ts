// Development only: empties everything the owner entered except securities and accounts (with their
// fee defaults), so local testing can start from a clean state. Started by opening the dev server
// with `?clean=test` (see App.tsx); the import sits behind import.meta.env.DEV, so this file is not
// part of the production build. Settings, exchange rates, the built-in strategies, saved queries and
// the audit log stay. A snapshot is taken first, so the data can be restored from the Data area.
import { writeAudit } from '../db/repositories/audit';
import { write, type ServiceEnv } from '../services/core';
import { rebuildDerived } from '../services/derived';

/** In delete order: transactions point at import_batches, options at option_strategies. */
const TARGETS = [
  { table: 'transactions', where: '' },
  { table: 'options', where: '' },
  { table: 'option_strategies', where: ' WHERE catalog_key IS NULL' },
  { table: 'tasks', where: '' },
  { table: 'watchlist', where: '' },
  { table: 'import_batches', where: '' },
] as const;

export type ClearCounts = Record<(typeof TARGETS)[number]['table'], number>;

/**
 * Deletes the rows once `confirm` (given the row counts) returns true. Returns the counts, or null
 * when nothing was deleted: refused, or nothing to delete.
 */
export async function clearData(env: ServiceEnv, confirm: (counts: ClearCounts) => boolean): Promise<ClearCounts | null> {
  const counts = {} as ClearCounts;
  for (const { table, where } of TARGETS) {
    counts[table] = Number((await env.db.exec(`SELECT count(*) AS n FROM ${table}${where}`))[0]?.n ?? 0);
  }
  if (Object.values(counts).every((n) => n === 0)) return null;
  if (!confirm(counts)) return null;

  await env.db.snapshot('pre-clean');
  await write(env, 'APP', async (ctx) => {
    for (const { table, where } of TARGETS) {
      if (counts[table] === 0) continue;
      await ctx.tx.exec(`DELETE FROM ${table}${where}`);
      await writeAudit(ctx, table, null, 'BULK', undefined, { cleared: counts[table] });
    }
    await rebuildDerived(ctx.tx);
  });
  return counts;
}

export function confirmInBrowser(c: ClearCounts): boolean {
  return window.confirm(
    [
      'למחוק את הנתונים הבאים מהדפדפן הזה?',
      '',
      `פעולות (כולל Stop Loss): ${c.transactions}`,
      `אופציות: ${c.options}`,
      `אסטרטגיות שהוספת: ${c.option_strategies}`,
      `משימות: ${c.tasks}`,
      `מניות במעקב: ${c.watchlist}`,
      `היסטוריית ייבוא: ${c.import_batches}`,
      '',
      'המניות, החשבונות וההגדרות נשארים. לפני המחיקה נשמר עותק אוטומטי באזור הנתונים.',
    ].join('\n'),
  );
}
