import { describe, expect, it } from 'vitest';
import { inDateRange, resolveRange, TODAY } from './filters';

describe('date range "today" marker', () => {
  it('resolves to the given day, so a saved range keeps ending today', () => {
    expect(resolveRange({ from: '2026-01-01', to: TODAY }, '2026-12-03')).toEqual({ from: '2026-01-01', to: '2026-12-03' });
    expect(resolveRange({ from: '2026-01-01', to: TODAY }, '2026-12-10')).toEqual({ from: '2026-01-01', to: '2026-12-10' });
    expect(resolveRange({ from: null, to: '2026-06-30' }, '2026-12-03')).toEqual({ from: null, to: '2026-06-30' });
  });
  it('is applied by inDateRange', () => {
    expect(inDateRange('2000-01-01', { from: '1999-01-01', to: TODAY })).toBe(true);
    expect(inDateRange('2999-01-01', { from: '1999-01-01', to: TODAY })).toBe(false);
  });
});
