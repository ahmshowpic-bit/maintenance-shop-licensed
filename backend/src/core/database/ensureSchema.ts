import Database from 'better-sqlite3-multiple-ciphers';
import { loadMigrationFiles } from './migrator';
import type { Db, DbCapabilities } from './connection';

/**
 * A database that arrives from outside (an old Android file that carries the TABLES only) can lack the views, triggers, indexes and
 * the search table that this program's screens and money rules depend on. The migrator cannot help: every migration number is already
 * recorded as applied, so it runs nothing.
 *
 * This fills in what is MISSING, using the exact text from the shipped migrations (built in memory, so nothing is parsed by hand).
 * It never changes an object that already exists: a same-name object with a different definition (Android may differ) is only reported.
 * No migration, no format change; tables and data are never touched.
 */
export interface EnsureResult { created: string[]; mismatched: string[]; failed: Array<{ name: string; type: string; error: string }> }

interface Obj { type: string; name: string; sql: string }

const norm = (sql: string): string => sql.replace(/\s+/g, ' ').replace(/\bIF NOT EXISTS\b/gi, '').replace(/"/g, '').trim().toLowerCase();

/**
 * The objects a healthy database has, in creation order (parents first), built from the shipped migrations.
 * `upTo` limits the reference to the migrations a database of that version should already have: filling in objects from
 * LATER migrations would create them ahead of the migration that owns them, and the migrator would then fail on the same
 * name when the upgrade actually runs.
 */
export function referenceObjects(migrationsDir: string, capabilities: DbCapabilities, upTo?: number): Obj[] {
  const mem = new Database(':memory:');
  try {
    const ok = (req: string): boolean => (req === 'fts5' ? capabilities.fts5 : req === 'fts5-trigram' ? capabilities.fts5Trigram : false);
    for (const m of loadMigrationFiles(migrationsDir)) if (m.requires.every(ok) && (upTo === undefined || m.version <= upTo)) mem.exec(m.sql);
    return (mem.prepare(`SELECT type, name, sql FROM sqlite_master
      WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND (type IN ('view','trigger','index') OR (type='table' AND sql LIKE 'CREATE VIRTUAL TABLE%'))
      ORDER BY rowid`).all() as Obj[]);
  } finally { mem.close(); }
}

export function ensureSchemaObjects(db: Db, migrationsDir: string, capabilities: DbCapabilities, log?: (level: 'info' | 'warn' | 'error', msg: string, data?: unknown) => void, upTo?: number): EnsureResult {
  const result: EnsureResult = { created: [], mismatched: [], failed: [] };
  const have = new Map((db.prepare(`SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'`).all() as Array<{ name: string; sql: string | null }>)
    .map((r) => [r.name.toLowerCase(), r.sql ?? '']));
  const reference = referenceObjects(migrationsDir, capabilities, upTo);
  // virtual tables first, then views, indexes, triggers (a trigger or view may refer to any of them); creation order is kept inside each kind
  const rank = (o: Obj): number => (o.type === 'table' ? 0 : o.type === 'view' ? 1 : o.type === 'index' ? 2 : 3);
  const todo: Obj[] = [];
  for (const o of [...reference].sort((a, b) => rank(a) - rank(b))) {
    const existing = have.get(o.name.toLowerCase());
    if (existing === undefined) todo.push(o);
    else if (existing && norm(existing) !== norm(o.sql)) result.mismatched.push(o.name);
  }
  for (const o of todo) {
    try {
      db.transaction(() => {
        db.exec(o.sql);
        if (o.type === 'table' && /content\s*=/.test(o.sql)) db.exec(`INSERT INTO ${o.name}(${o.name}) VALUES ('rebuild')`);   // search table: fill it from the items
      })();
      result.created.push(o.name);
    } catch (e) {
      result.failed.push({ name: o.name, type: o.type, error: e instanceof Error ? e.message : String(e) });
    }
  }
  if (result.created.length) log?.('info', 'schema objects were missing and have been created', { created: result.created });
  if (result.mismatched.length) log?.('warn', 'schema objects exist with a different definition; left as they are', { objects: result.mismatched });
  if (result.failed.length) log?.('error', 'schema objects could not be created', { failed: result.failed });
  return result;
}
