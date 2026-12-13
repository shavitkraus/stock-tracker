import { describe, expect, it } from 'vitest';
import { distinctIndustries, quoteUnitFor } from './securityFormFields';

describe('quoteUnitFor', () => {
  it('keeps an agorot-priced security in agorot when shekel is chosen', () => {
    expect(quoteUnitFor('ILS', 'ILA')).toBe('ILA');
    expect(quoteUnitFor('ILS', 'ILS')).toBe('ILS');
  });

  it('stores a new shekel security in ILS, and dollar as USD', () => {
    expect(quoteUnitFor('ILS', null)).toBe('ILS');
    expect(quoteUnitFor('ILS', 'USD')).toBe('ILS');
    expect(quoteUnitFor('USD', 'ILA')).toBe('USD');
  });
});

describe('distinctIndustries', () => {
  it('lists each industry once, trimmed and sorted, ignoring empty values', () => {
    const rows = [{ industry: 'Tech' }, { industry: ' tech ' }, { industry: null }, { industry: '' }, { industry: 'Energy' }];
    expect(distinctIndustries(rows)).toEqual(['Energy', 'Tech']);
    expect(distinctIndustries([{ industry: 'בנקים' }, { industry: 'בנקים' }])).toEqual(['בנקים']);
  });
});
