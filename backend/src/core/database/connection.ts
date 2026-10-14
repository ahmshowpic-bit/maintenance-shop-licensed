import Database from 'better-sqlite3-multiple-ciphers';
import fs from 'node:fs';
import path from 'node:path';
import { AppError } from '../errors';

export type Db = Database.Database;

export interface DbCapabilities {
  sqliteVersion: string;
  fts5: boolean;
  /** FTS5 'trigram' tokenizer (substring search); needs SQLite >= 3.34. */
  fts5Trigram: boolean;
}

export interface AppDatabase {
  db: Db;
  path: string;
  capabilities: DbCapabilities;
  close(): void;
}

export interface OpenOptions {
  path: string;
  /** 32 raw bytes from KeyManager. */
  key: Buffer;
  readonly?: boolean;
}

const hex = (key: Buffer): string => {
  if (key.length !== 32) throw new AppError('DB_KEY_INVALID', 'Database key must be 32 bytes', 500);
  return key.toString('hex');                // [0-9a-f]{64} only -> safe to interpolate in PRAGMA
};

/**
 * Opens (or creates) the AES-256 encrypted database.
 * Cipher: SQLCipher scheme (AES-256-CBC + HMAC) via SQLite3 Multiple Ciphers.
 * The key is passed as a raw 256-bit key (x'..'), so no password KDF cost on every start.
 */
export function openDatabase(opts: OpenOptions): AppDatabase {
  fs.mkdirSync(path.dirname(opts.path), { recursive: true });
  const db = new Database(opts.path, { readonly: opts.readonly ?? false });

  try {
    db.pragma(`cipher = 'sqlcipher'`);       // must precede key
    db.pragma(`key = "x'${hex(opts.key)}'"`);
    db.prepare('SELECT count(*) FROM sqlite_master').get();   // wrong key => "file is not a database"
  } catch (e) {
    db.close();
    throw new AppError('DB_KEY_INVALID', 'Cannot open the database with the supplied key', 500,
      { cause: e instanceof Error ? e.message : String(e) });
  }

  if (!opts.readonly) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');         // money first: no lost commits on power cut
  }
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('trusted_schema = OFF');

  return { db, path: opts.path, capabilities: probeCapabilities(db), close: () => db.close() };
}

function probeCapabilities(db: Db): DbCapabilities {
  const sqliteVersion = (db.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v;
  const tryCreate = (ddl: string): boolean => {
    try { db.exec(`CREATE VIRTUAL TABLE temp.__probe USING ${ddl}; DROP TABLE temp.__probe;`); return true; }
    catch { try { db.exec('DROP TABLE IF EXISTS temp.__probe'); } catch { /* ignore */ } return false; }
  };
  const fts5 = tryCreate('fts5(x)');
  const fts5Trigram = fts5 && tryCreate(`fts5(x, tokenize='trigram')`);
  return { sqliteVersion, fts5, fts5Trigram };
}
