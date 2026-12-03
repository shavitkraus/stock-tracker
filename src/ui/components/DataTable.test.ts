import { describe, expect, it } from 'vitest';
import { defaultExportValue } from './DataTable';

describe('defaultExportValue', () => {
  it('turns dates and timestamps into date cells and keeps other values', () => {
    expect(defaultExportValue('2026-11-15')).toEqual({ date: '2026-11-15' });
    expect(defaultExportValue('2026-11-15T07:17:00Z')).toEqual({ dateTime: '2026-11-15T07:17:00Z' });
    expect(defaultExportValue('NVDA')).toBe('NVDA');
    expect(defaultExportValue(12.5)).toBe(12.5);
    expect(defaultExportValue(null)).toBeNull();
  });
});
