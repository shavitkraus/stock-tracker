import { describe, expect, it } from 'vitest';
import { auditDiff, auditFilters, EMPTY_AUDIT_FILTER, formatAuditTime, israelDayStartUtc, parseAuditJson } from './auditView';

describe('audit log filters', () => {
  it('sends nothing for the empty filter', () => {
    expect(auditFilters(EMPTY_AUDIT_FILTER)).toEqual([]);
  });

  it('matches the table inside comma-separated lists; dates are Israel days as UTC instants', () => {
    expect(auditFilters({ table: 'transactions', action: 'UPDATE', origin: 'DATA_AREA', from: '2026-01-01', to: null })).toEqual([
      { column: 'table_name', op: 'contains', value: 'transactions' },
      { column: 'action', op: 'equals', value: 'UPDATE' },
      { column: 'origin', op: 'equals', value: 'DATA_AREA' },
      { column: 'ts', op: 'range', min: '2025-12-31T22:00:00.000Z', max: null },
    ]);
  });

  it('ends the "to" day at the last millisecond before the next Israel midnight', () => {
    expect(auditFilters({ ...EMPTY_AUDIT_FILTER, from: null, to: '2026-07-15' })).toEqual([
      { column: 'ts', op: 'range', min: null, max: '2026-07-15T20:59:59.999Z' },
    ]);
  });

  it('finds Israel midnight in winter (+2) and summer (+3), also across the clock changes', () => {
    expect(israelDayStartUtc('2026-12-07')).toBe('2026-12-06T22:00:00.000Z');
    expect(israelDayStartUtc('2026-07-15')).toBe('2026-07-14T21:00:00.000Z');
    // 2026: summer time starts Friday 27 March, ends Sunday 25 October.
    expect(israelDayStartUtc('2026-03-27')).toBe('2026-03-26T22:00:00.000Z');
    expect(israelDayStartUtc('2026-03-28')).toBe('2026-03-27T21:00:00.000Z');
    expect(israelDayStartUtc('2026-10-25')).toBe('2026-10-24T21:00:00.000Z');
    expect(israelDayStartUtc('2026-10-26')).toBe('2026-10-25T22:00:00.000Z');
  });
});

describe('audit time display', () => {
  it('shows the stored UTC time in Israel time with seconds', () => {
    expect(formatAuditTime('2026-12-06T22:30:05.123Z')).toBe('07/12/2026 00:30:05');
    expect(formatAuditTime('2026-07-14T21:00:00.000Z')).toBe('15/07/2026 00:00:00');
  });

  it('shows unparsable or empty values as they are', () => {
    expect(formatAuditTime('not a time')).toBe('not a time');
    expect(formatAuditTime(null)).toBe('');
  });
});

describe('audit before / after view', () => {
  it('marks only the changed fields of an update', () => {
    const d = auditDiff('{"id":1,"name":"A","price":10}', '{"id":1,"name":"B","price":10,"notes":null}');
    expect(d.lines).toEqual([
      { field: 'id', before: '1', after: '1', changed: false },
      { field: 'name', before: 'A', after: 'B', changed: true },
      { field: 'price', before: '10', after: '10', changed: false },
      { field: 'notes', before: undefined, after: 'null', changed: true },
    ]);
  });

  it('shows an insert without marking every field as changed', () => {
    const d = auditDiff(null, '{"id":3,"name":"X"}');
    expect(d.lines.map((l) => [l.field, l.before, l.after, l.changed])).toEqual([
      ['id', undefined, '3', false],
      ['name', undefined, 'X', false],
    ]);
  });

  it('keeps nested values readable and non-object JSON as text', () => {
    const d = auditDiff(null, '{"sql":"DELETE FROM tasks","params":[1,"a"],"changes":2}');
    expect(d.lines[1]).toEqual({ field: 'params', before: undefined, after: '[1,"a"]', changed: false });
    expect(parseAuditJson('not json')).toEqual({ kind: 'other', text: 'not json' });
    expect(parseAuditJson('')).toEqual({ kind: 'none' });
    expect(auditDiff('[1,2]', null).beforeText).toBe('[\n  1,\n  2\n]');
  });
});
