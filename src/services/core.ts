// Shared service plumbing: environment, write transactions, errors.
import type { DbClient } from '../db/client';
import type { AuditOrigin, WriteContext } from '../db/repositories/audit';

export interface ServiceEnv {
  db: DbClient;
  /** Injected for tests; defaults to the real clock. */
  clock?: () => Date;
}

export const nowIso = (env: ServiceEnv): string => (env.clock?.() ?? new Date()).toISOString();

/** Runs `fn` in one database transaction with a write context. */
export function write<T>(env: ServiceEnv, origin: AuditOrigin, fn: (ctx: WriteContext) => Promise<T>): Promise<T> {
  return env.db.transaction((tx) => fn({ tx, origin, now: nowIso(env) }));
}

export interface Issue {
  /** Field name in camelCase, or '' for the whole record. */
  path: string;
  /** Stable code for the UI's translated message. */
  code: string;
  /** English fallback text. */
  message: string;
  params?: Record<string, string | number>;
}

/** A record failed validation. The UI shows each issue next to its field. */
export class ValidationError extends Error {
  readonly issues: Issue[];
  constructor(issues: Issue[]) {
    super(issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; '));
    this.name = 'ValidationError';
    this.issues = issues;
  }
}

export class NotFoundError extends Error {
  constructor(what: string, id: number) {
    super(`${what} ${id} not found`);
    this.name = 'NotFoundError';
  }
}
