import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Logger } from 'pino';
import { AppError } from '../errors';
import { APP_SCHEMA_MAX } from '../../../../shared/types/settings';
import type { Db, DbCapabilities } from './connection';

export { APP_SCHEMA_MAX };

export interface MigrationFile {
  version: number;
  name: string;
  file: string;
  sql: string;
  checksum: string;
  requires: string[];           // from a "-- @requires: fts5-trigram" header line
}

export interface MigrateResult { applied: string[]; skipped: string[]; currentVersion: number }

export interface MigratorOptions {
  db: Db;
  dir: string;                  // folder holding NNN_name.sql (ship it via electron-builder extraResources)
  capabilities: DbCapabilities;
  logger?: Logger;
  /** Called once, only when there is something to apply to a NON-empty database (take a safety backup here). */
  beforeMigrate?: (pending: MigrationFile[]) => void;
}

// schema_migrations is created here (not in a numbered file) because the migrator needs it to exist first.
const BOOTSTRAP = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  checksum   TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;`;

const FILE_RE = /^(\d{3,})_([a-z0-9_]+)\.sql$/;

export function loadMigrationFiles(dir: string): MigrationFile[] {
  const files = fs.readdirSync(dir).filter((f) => FILE_RE.test(f)).sort();
  const out = files.map((file): MigrationFile => {
    const [, v, name] = FILE_RE.exec(file)!;
    // Normalise line endings so git autocrlf on Windows cannot change the checksum.
    const sql = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
    const requires = [...sql.matchAll(/^--\s*@requires:\s*(.+)$/gm)].flatMap((m) => m[1]!.trim().split(/[\s,]+/));
    return { version: Number(v), name: name!, file, sql, checksum: createHash('sha256').update(sql).digest('hex'), requires };
  });
  const versions = out.map((m) => m.version);
  if (new Set(versions).size !== versions.length) {
    throw new AppError('MIGRATION_FAILED', 'Duplicate migration version numbers', 500);
  }
  return out;
}

const supports = (req: string, c: DbCapabilities): boolean =>
  req === 'fts5' ? c.fts5 : req === 'fts5-trigram' ? c.fts5Trigram : false;

export function migrate(opts: MigratorOptions): MigrateResult {
  const { db, capabilities, logger } = opts;
  db.exec(BOOTSTRAP);

  const files = loadMigrationFiles(opts.dir);
  const appliedRows = db.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version').all() as
    Array<{ version: number; name: string; checksum: string }>;
  const tooNew = appliedRows.filter((r) => r.version > APP_SCHEMA_MAX);
  if (tooNew.length) throw new AppError('DB_TOO_NEW', `Database schema ${tooNew[tooNew.length - 1]!.version} is newer than this program (max ${APP_SCHEMA_MAX})`, 500);
  const applied = new Map(appliedRows.map((r) => [r.version, r]));
  const known = new Map(files.map((f) => [f.version, f]));

  for (const row of appliedRows) {
    const f = known.get(row.version);
    if (!f) throw new AppError('DB_TOO_NEW', `Database has migration ${row.version}_${row.name} unknown to this app version`, 500);
    if (f.checksum !== row.checksum) {
      throw new AppError('MIGRATION_FAILED', `Migration ${f.file} was modified after being applied. Never edit applied migrations; add a new one.`, 500);
    }
  }

  const pending = files.filter((f) => !applied.has(f.version));
  const runnable: MigrationFile[] = [];
  const skipped: string[] = [];
  for (const m of pending) {
    if (m.requires.every((r) => supports(r, capabilities))) runnable.push(m);
    else { skipped.push(m.file); logger?.warn({ file: m.file, requires: m.requires }, 'optional migration skipped'); }
  }

  const hasData = (db.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name <> 'schema_migrations'`).get() as { n: number }).n > 0;
  if (runnable.length && hasData) opts.beforeMigrate?.(runnable);

  const insert = db.prepare('INSERT INTO schema_migrations (version, name, checksum) VALUES (?, ?, ?)');
  const appliedNow: string[] = [];
  for (const m of runnable) {
    try {
      db.transaction(() => { db.exec(m.sql); insert.run(m.version, m.name, m.checksum); }).immediate();
    } catch (e) {
      throw new AppError('MIGRATION_FAILED', `Migration ${m.file} failed: ${e instanceof Error ? e.message : String(e)}`, 500);
    }
    appliedNow.push(m.file);
    logger?.info({ file: m.file }, 'migration applied');
  }

  const fk = db.pragma('foreign_key_check') as unknown[];
  if (fk.length) throw new AppError('MIGRATION_FAILED', 'foreign_key_check reported violations after migration', 500, fk);

  const currentVersion = (db.prepare('SELECT COALESCE(MAX(version),0) AS v FROM schema_migrations').get() as { v: number }).v;
  if (currentVersion > APP_SCHEMA_MAX) throw new AppError('DB_TOO_NEW', `Database schema ${currentVersion} is newer than this program (max ${APP_SCHEMA_MAX})`, 500);
  db.pragma(`user_version = ${currentVersion}`);
  return { applied: appliedNow, skipped, currentVersion };
}
