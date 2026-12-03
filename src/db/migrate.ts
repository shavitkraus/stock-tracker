// Numbered migrations in ./migrations/NNN_name.sql, tracked with PRAGMA user_version.

const files = import.meta.glob<string>('./migrations/*.sql', { query: '?raw', import: 'default', eager: true });

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = Object.entries(files)
  .map(([path, sql]) => {
    const match = /\/(\d+)_([^/]+)\.sql$/.exec(path);
    if (!match) throw new Error(`Bad migration file name: ${path}`);
    return { version: Number(match[1]), name: match[2]!, sql };
  })
  .sort((a, b) => a.version - b.version);

export const LATEST_SCHEMA_VERSION = MIGRATIONS.at(-1)?.version ?? 0;

export interface MigrationTarget {
  userVersion(): number;
  /** Runs a multi-statement script. */
  script(sql: string): void;
}

/** True when an existing database (version > 0) is about to be changed by migrations. */
export function needsUpgrade(currentVersion: number): boolean {
  return currentVersion > 0 && currentVersion < LATEST_SCHEMA_VERSION;
}

/**
 * Applies every pending migration, each in its own transaction.
 * Callers snapshot the database first when `needsUpgrade` says so (spec §13.5).
 */
export function migrate(target: MigrationTarget): number {
  const current = target.userVersion();
  if (current > LATEST_SCHEMA_VERSION) {
    throw new Error(
      `Database schema version ${current} is newer than this app (${LATEST_SCHEMA_VERSION}). Update the app.`,
    );
  }
  const pending = MIGRATIONS.filter((m) => m.version > current);
  for (const m of pending) {
    target.script('BEGIN IMMEDIATE');
    try {
      target.script(m.sql);
      target.script(`PRAGMA user_version = ${m.version}`);
      target.script('COMMIT');
    } catch (err) {
      target.script('ROLLBACK');
      throw new Error(`Migration ${m.version}_${m.name} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return LATEST_SCHEMA_VERSION;
}
