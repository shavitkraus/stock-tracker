// Editing a security from its form: fields and manual price in ONE database transaction, so a
// rejected price never leaves half an edit saved. A change between ILS and ILA (agorot) converts
// the stored price, which is kept in the quote unit (spec §5).
import { dec, store6 } from '../domain/money';
import type { QuoteUnit } from '../domain/types';
import { securityFromRow } from '../db/repositories/rows';
import { getRow } from '../db/sql';
import { NotFoundError, ValidationError, write, type ServiceEnv } from './core';
import { setManualPriceIn, updateSecurityIn, type SecurityDraft } from './securities';

/** The same price expressed in another quote unit, or null when the units are not ILS/ILA. */
export function convertPriceUnit(price: number, from: QuoteUnit, to: QuoteUnit): number | null {
  if (from === to) return price;
  if (from === 'ILS' && to === 'ILA') return store6(dec(price).times(100));
  if (from === 'ILA' && to === 'ILS') return store6(dec(price).div(100));
  return null;
}

/**
 * Saves the form. `price` is the manual price in the NEW quote unit (null = leave as is).
 * When the unit changes ILS↔ILA and no new price is given, the stored price is converted.
 */
export function editSecurity(env: ServiceEnv, id: number, draft: SecurityDraft, price: number | null): Promise<void> {
  return write(env, 'APP', async (ctx) => {
    const row = await getRow(ctx.tx, 'securities', id);
    if (!row) throw new NotFoundError('Security', id);
    const before = securityFromRow(row);
    const isCustom = draft.isCustom ?? false;
    if (price !== null && !isCustom && !(price > 0)) {
      throw new ValidationError([{ path: 'manualPrice', code: 'positive', message: 'Must be greater than zero' }]);
    }
    await updateSecurityIn(ctx, id, draft);
    let next = price;
    if (next === null && before.currentPrice !== null && before.currency !== draft.currency) {
      next = convertPriceUnit(before.currentPrice, before.currency, draft.currency);
    }
    if (next !== null && next !== before.currentPrice) await setManualPriceIn(ctx, id, next);
  });
}
