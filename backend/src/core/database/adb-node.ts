/** Node adapter over the real desktop driver: lets the ported async code run the existing test suite unmodified. */
import type Database from 'better-sqlite3-multiple-ciphers';
import { normalizeParams, type ADb, type RunResult } from './adb';

export class NodeADb implements ADb {
  txDepth = 0;
  constructor(private readonly db: Database.Database) {}
  get inTransaction(): boolean { return this.txDepth > 0; }
  async exec(sql: string): Promise<void> { this.db.exec(sql); }
  async pragma(s: string): Promise<void> { this.db.pragma(s); }
  async run(sql: string, ...args: unknown[]): Promise<RunResult> {
    const n = normalizeParams(sql, args);
    const r = this.db.prepare(n.sql).run(...(n.values as never[]));
    return { changes: r.changes, lastId: Number(r.lastInsertRowid) };
  }
  async get<T = unknown>(sql: string, ...args: unknown[]): Promise<T | undefined> {
    const n = normalizeParams(sql, args);
    return this.db.prepare(n.sql).get(...(n.values as never[])) as T | undefined;
  }
  async all<T = unknown>(sql: string, ...args: unknown[]): Promise<T[]> {
    const n = normalizeParams(sql, args);
    return this.db.prepare(n.sql).all(...(n.values as never[])) as T[];
  }
}
