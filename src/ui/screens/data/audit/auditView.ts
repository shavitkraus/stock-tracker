// Pure parts of the audit log viewer (spec §11.3): the filters sent to readTable and a
// field-by-field view of an entry's before / after JSON.
import type { SqlValue } from '../../../../db/protocol';
import type { ColumnFilter, SortKey } from '../../../../services/dataArea';
import { addDays, nowInJerusalem } from '../../../../domain/dates';

export const AUDIT_ACTIONS = ['INSERT', 'UPDATE', 'DELETE', 'BULK'] as const;
export const AUDIT_ORIGINS = ['APP', 'DATA_AREA', 'SQL_CONSOLE', 'IMPORT', 'RESTORE'] as const;

export interface AuditFilterState {
  /** '' = every table. */
  table: string;
  action: string;
  origin: string;
  /** 'YYYY-MM-DD', a date in Israel (auditFilters turns it into UTC instants); null = open. */
  from: string | null;
  to: string | null;
}

export const EMPTY_AUDIT_FILTER: AuditFilterState = { table: '', action: '', origin: '', from: null, to: null };

/** Newest first; the id keeps entries of the same instant in write order. */
export const AUDIT_SORT: SortKey[] = [
  { column: 'ts', dir: 'desc' },
  { column: 'id', dir: 'desc' },
];

/**
 * Filters for readTable on audit_log. The table filter matches inside the column, because an SQL
 * console entry lists every table it wrote, comma-separated ("transactions,holdings_cache").
 */
export function auditFilters(s: AuditFilterState): ColumnFilter[] {
  const out: ColumnFilter[] = [];
  if (s.table) out.push({ column: 'table_name', op: 'contains', value: s.table });
  if (s.action) out.push({ column: 'action', op: 'equals', value: s.action });
  if (s.origin) out.push({ column: 'origin', op: 'equals', value: s.origin });
  // The dates are Israel dates; ts is stored in UTC, so compare against the exact UTC instants.
  if (s.from || s.to) {
    out.push({
      column: 'ts',
      op: 'range',
      min: s.from ? israelDayStartUtc(s.from) : null,
      max: s.to ? new Date(Date.parse(israelDayStartUtc(addDays(s.to, 1))) - 1).toISOString() : null,
    });
  }
  return out;
}

/** The UTC instant (ISO, as stored in audit_log.ts) at which an Israel calendar day begins. */
export function israelDayStartUtc(date: string): string {
  const asUtc = (day: string, time = '00:00') => {
    const [y = 0, m = 1, d = 1] = day.split('-').map(Number);
    const [h = 0, min = 0] = time.split(':').map(Number);
    return Date.UTC(y, m - 1, d, h, min);
  };
  const wall = asUtc(date);
  // Israel's offset is +2 or +3 and changes at 02:00, so midnight is never ambiguous; two
  // passes settle the offset that applies at that midnight.
  let t = wall;
  for (let i = 0; i < 2; i++) {
    const local = nowInJerusalem(new Date(t));
    t = wall - (asUtc(local.date, local.time) - t);
  }
  return new Date(t).toISOString();
}

const israelTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** A stored UTC timestamp shown in Israel time: dd/MM/yyyy HH:mm:ss. Unparsable values are shown as stored. */
export function formatAuditTime(ts: SqlValue | undefined): string {
  if (typeof ts !== 'string' || !ts) return ts === null || ts === undefined ? '' : String(ts);
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return ts;
  const p = Object.fromEntries(israelTime.formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}:${p.second}`;
}

export type ParsedJson =
  | { kind: 'none' }
  | { kind: 'object'; value: Record<string, unknown> }
  | { kind: 'other'; text: string };

export function parseAuditJson(v: SqlValue | undefined): ParsedJson {
  if (v === null || v === undefined || v === '') return { kind: 'none' };
  const text = typeof v === 'string' ? v : String(v);
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { kind: 'object', value: parsed as Record<string, unknown> };
    return { kind: 'other', text: JSON.stringify(parsed, null, 2) };
  } catch {
    return { kind: 'other', text };
  }
}

/** A value of the JSON as one line of text: strings as they are, everything else as JSON. */
export function jsonText(v: unknown): string {
  return typeof v === 'string' ? v : JSON.stringify(v);
}

export interface DiffLine {
  field: string;
  /** undefined = the field is not in that side (an insert has no "before"). */
  before: string | undefined;
  after: string | undefined;
  changed: boolean;
}

export interface AuditDiff {
  /** Field by field, in the order of "before" then fields only in "after". */
  lines: DiffLine[];
  /** A side that is not a JSON object, shown as text. */
  beforeText?: string;
  afterText?: string;
}

export function auditDiff(beforeJson: SqlValue | undefined, afterJson: SqlValue | undefined): AuditDiff {
  const b = parseAuditJson(beforeJson);
  const a = parseAuditJson(afterJson);
  const bo = b.kind === 'object' ? b.value : {};
  const ao = a.kind === 'object' ? a.value : {};
  const fields = [...Object.keys(bo), ...Object.keys(ao).filter((k) => !(k in bo))];
  const lines = fields.map((field): DiffLine => {
    const before = field in bo ? jsonText(bo[field]) : undefined;
    const after = field in ao ? jsonText(ao[field]) : undefined;
    // An insert or a delete shows its values plainly; only an update marks what changed.
    const changed = b.kind === 'object' && a.kind === 'object' && before !== after;
    return { field, before, after, changed };
  });
  return {
    lines,
    beforeText: b.kind === 'other' ? b.text : undefined,
    afterText: a.kind === 'other' ? a.text : undefined,
  };
}
