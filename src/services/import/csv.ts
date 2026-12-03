// RFC 4180 CSV reading for the imports (spec §12): BOM, quoted fields with "" escapes and line
// breaks, CRLF / LF / CR line ends. Headers are matched by trimmed text, never by position.

export interface CsvRecord {
  /** Cells as read (unquoted, untrimmed). */
  cells: string[];
  /** The record's text exactly as in the file, without its line end (used for source_hash). */
  raw: string;
  /** 1-based line number where the record starts. */
  line: number;
}

/** Parses CSV text into records. Fully blank lines are dropped. */
export function parseCsv(text: string): CsvRecord[] {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let start = 0;
  let line = 1;
  let startLine = 1;
  let i = 0;

  const endRecord = (end: number) => {
    cells.push(cell);
    const raw = s.slice(start, end);
    if (!(cells.length === 1 && cells[0] === '')) records.push({ cells, raw, line: startLine });
    cells = [];
    cell = '';
  };

  while (i < s.length) {
    const ch = s[i]!;
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      if (ch === '\n') line++;
      cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
      i++;
    } else if (ch === ',') {
      cells.push(cell);
      cell = '';
      i++;
    } else if (ch === '\r' || ch === '\n') {
      endRecord(i);
      i += ch === '\r' && s[i + 1] === '\n' ? 2 : 1;
      line++;
      start = i;
      startLine = line;
    } else {
      cell += ch;
      i++;
    }
  }
  if (start < s.length || cell !== '' || cells.length) endRecord(s.length);
  return records;
}

export interface CsvTable<K extends string> {
  /** Column index per wanted header; -1 when missing. */
  columns: Record<K, number>;
  /** Wanted headers that are not in the file. */
  missing: K[];
  rows: { values: Record<K, string>; raw: string; line: number }[];
}

/**
 * Reads a CSV with a header row and returns the wanted columns by name (trimmed match).
 * `wanted` maps a field key to the header text(s) that may carry it.
 */
export function readTable<K extends string>(text: string, wanted: Record<K, readonly string[]>): CsvTable<K> {
  const [header, ...body] = parseCsv(text);
  const names = (header?.cells ?? []).map((h) => h.trim());
  const columns = {} as Record<K, number>;
  const missing: K[] = [];
  for (const key of Object.keys(wanted) as K[]) {
    const idx = names.findIndex((n) => wanted[key].includes(n));
    columns[key] = idx;
    if (idx < 0) missing.push(key);
  }
  const rows = body.map((r) => {
    const values = {} as Record<K, string>;
    for (const key of Object.keys(columns) as K[]) {
      const idx = columns[key];
      values[key] = idx >= 0 ? (r.cells[idx] ?? '').trim() : '';
    }
    return { values, raw: r.raw, line: r.line };
  });
  return { columns, missing, rows };
}

/** SHA-256 of a text, lower-case hex (Web Crypto: browser and Node). */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * source_hash of each row (spec §8.8): the raw line (trailing white space removed) plus its
 * occurrence index among identical lines of the file, so two identical rows stay two rows.
 */
export async function rowHashes(raws: readonly string[]): Promise<string[]> {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (const raw of raws) {
    const norm = raw.replace(/\s+$/, '');
    const n = seen.get(norm) ?? 0;
    seen.set(norm, n + 1);
    out.push(await sha256Hex(n === 0 ? norm : `${norm}\u0000${n}`));
  }
  return out;
}

/** "Error" cells of spreadsheet exports become empty (spec §12.1 rule 3). */
export function clean(value: string): string {
  const v = value.trim();
  return /^#(VALUE|N\/A|REF|NAME\?|DIV\/0|NUM|NULL)!?$/i.test(v) ? '' : v;
}

/** Parses a number cell: currency symbols, spaces and thousands separators removed. '' → null, bad → undefined. */
export function parseNumberCell(value: string): number | null | undefined {
  const v = clean(value).replace(/[\s$₪€,]/g, '');
  if (v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}
