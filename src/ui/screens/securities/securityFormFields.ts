// Pure helpers of the security editor (spec §9.8), unit tested.
import type { Currency, QuoteUnit } from '../../../domain/types';

/**
 * Agorot is a storage unit only (owner, 2026-12-10): the editor offers shekel and dollar. The
 * quote unit behind "shekel" is the one already stored (ILS or ILA) and stays unchanged on edit;
 * a new security is stored in ILS, as the import does (addendum: TASE prices are in shekels and
 * automatic quotes in agorot are normalised on arrival).
 */
export function quoteUnitFor(choice: Currency, stored: QuoteUnit | null | undefined): QuoteUnit {
  if (choice === 'USD') return 'USD';
  return stored === 'ILA' ? 'ILA' : 'ILS';
}

const collator = new Intl.Collator(['he', 'en'], { sensitivity: 'base' });

/** The industries (תחום) already in use, distinct (case-insensitive) and sorted, for the combobox. */
export function distinctIndustries(securities: readonly { industry: string | null }[]): string[] {
  const seen = new Map<string, string>();
  for (const s of securities) {
    const v = s.industry?.trim();
    if (v && !seen.has(v.toLocaleLowerCase())) seen.set(v.toLocaleLowerCase(), v);
  }
  return [...seen.values()].sort(collator.compare);
}
