import type { Database } from '@sqlite.org/sqlite-wasm';
import type { Row, SqlValue } from './protocol';

/** Runs one statement (with optional positional parameters) and returns its rows as objects. */
export function execOn(db: Database, sql: string, params?: SqlValue[]): Row[] {
  return db.exec({
    sql,
    bind: params && params.length > 0 ? params : undefined,
    rowMode: 'object',
    returnValue: 'resultRows',
  }) as Row[];
}

/** Runs a script of several statements without parameters (used by migrations). */
export function execScript(db: Database, sql: string): void {
  db.exec(sql);
}
