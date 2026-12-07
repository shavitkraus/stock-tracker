// The GitHub token never leaves the database (spec §6.4): helpers to mask it in values.
import { GITHUB_TOKEN_KEY, MASK, type Row, type SqlValue } from './protocol';

const decoder = new TextDecoder('utf-8', { fatal: false });

/** A cell that equals or contains the token (as text or as UTF-8 bytes) becomes MASK. */
export function maskTokenValue(value: SqlValue, token: string | null): SqlValue {
  if (!token) return value;
  if (typeof value === 'string') return value.includes(token) ? MASK : value;
  if (value instanceof Uint8Array) return decoder.decode(value).includes(token) ? MASK : value;
  return value;
}

/** Masks a whole row: the token setting by key, and any cell containing the token's text. */
export function maskTokenRow<T extends Row>(table: string, row: T, token: string | null): T {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) out[k] = maskTokenValue(v, token);
  if (table === 'settings' && out.key === GITHUB_TOKEN_KEY && 'value' in out) out.value = MASK;
  return out as T;
}

/** The token as stored (JSON string value of the setting), decoded; null when not set. */
export function decodeTokenSetting(raw: SqlValue | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const text = typeof raw === 'string' ? raw : String(raw);
  try {
    const v: unknown = JSON.parse(text);
    // A cleared token is stored as "" (Settings → remove): no token.
    return typeof v === 'string' ? v || null : text || null;
  } catch {
    return text || null;
  }
}

/** Masks string values of a write's before / after record that contain the token. */
export function maskTokenText<T extends Record<string, unknown>>(row: T, token: string | null): T {
  if (!token) return row;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) out[k] = typeof v === 'string' && v.includes(token) ? MASK : v;
  return out as T;
}

/** True when the UTF-8 bytes of `text` occur anywhere in `bytes` (a whole-file scan). */
export function containsText(bytes: Uint8Array, text: string): boolean {
  const needle = new TextEncoder().encode(text);
  if (needle.length === 0 || needle.length > bytes.length) return false;
  const first = needle[0]!;
  for (let i = bytes.indexOf(first); i >= 0 && i + needle.length <= bytes.length; i = bytes.indexOf(first, i + 1)) {
    let j = 1;
    while (j < needle.length && bytes[i + j] === needle[j]) j++;
    if (j === needle.length) return true;
  }
  return false;
}
