import { describe, expect, it } from 'vitest';
import type { SecurityRow } from '../../../services/appData';
import { EMPTY_SECURITY_FILTERS, filterSecurities, matchesCurrency } from './securityFilters';

const row = (id: number, currency: SecurityRow['currency']) =>
  ({ id, name: `S${id}`, ticker: `T${id}`, exchange: currency === 'USD' ? 'NASDAQ' : 'TASE', securityType: 'STOCK', currency, priceStatus: 'OK' }) as SecurityRow;

describe('currency filter', () => {
  it('matches agorot-priced securities under shekel', () => {
    expect(matchesCurrency('ILS', 'ILS')).toBe(true);
    expect(matchesCurrency('ILA', 'ILS')).toBe(true);
    expect(matchesCurrency('USD', 'ILS')).toBe(false);
    expect(matchesCurrency('ILA', 'USD')).toBe(false);
    expect(matchesCurrency('ILA', 'ALL')).toBe(true);
  });

  it('reads a saved agorot filter from an older version as shekel', () => {
    expect(matchesCurrency('ILS', 'ILA')).toBe(true);
    expect(matchesCurrency('ILA', 'ILA')).toBe(true);
  });

  it('filters rows', () => {
    const rows = [row(1, 'ILS'), row(2, 'ILA'), row(3, 'USD')];
    expect(filterSecurities(rows, { ...EMPTY_SECURITY_FILTERS, currency: 'ILS' }, new Set()).map((s) => s.id)).toEqual([1, 2]);
    expect(filterSecurities(rows, { ...EMPTY_SECURITY_FILTERS, currency: 'USD' }, new Set()).map((s) => s.id)).toEqual([3]);
  });
});
