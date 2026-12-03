// Applying a published quote to a security (spec §6.4): unit normalisation only.
import { dec, round6 } from './money';
import type { QuoteUnit } from './types';

export type QuoteOutcome = { ok: true; price: number } | { ok: false; error: string };

/**
 * Converts a quote's price into the security's quote unit.
 * ILA ↔ ILS divides or multiplies by 100; any other currency mismatch is a failure.
 */
export function normaliseQuote(securityUnit: QuoteUnit, quotePrice: number, quoteCurrency: string | null): QuoteOutcome {
  const qc = (quoteCurrency ?? '').toUpperCase();
  if (!Number.isFinite(quotePrice) || quotePrice <= 0) return { ok: false, error: 'Quote has no valid price' };
  if (qc === securityUnit) return { ok: true, price: round6(dec(quotePrice)).toNumber() };
  if (qc === 'ILA' && securityUnit === 'ILS') return { ok: true, price: round6(dec(quotePrice).div(100)).toNumber() };
  if (qc === 'ILS' && securityUnit === 'ILA') return { ok: true, price: round6(dec(quotePrice).times(100)).toNumber() };
  return {
    ok: false,
    error: `Quote currency ${qc || '(none)'} does not match the security's currency ${securityUnit}`,
  };
}
