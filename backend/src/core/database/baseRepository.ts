import type Database from 'better-sqlite3-multiple-ciphers';
import { nowIso } from '../utils/dates';
import type { Db } from './connection';
import { noCache, cachedRead } from './readCache';
import { assertInTransaction } from './transaction';

const camel = (s: string): string => s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** snake_case row -> camelCase object. `bools` lists camelCase keys stored as 0/1 (NULL stays null). */
export function mapRow<T>(row: unknown, bools: readonly string[] = []): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
    const key = camel(k);
    out[key] = bools.includes(key) && v !== null ? v === 1 : v;
  }
  return out as T;
}
export const mapRows = <T>(rows: unknown[], bools: readonly string[] = []): T[] => rows.map((r) => mapRow<T>(r, bools));

/** SQLite cannot bind booleans/undefined. */
export const toSql = (v: unknown): unknown => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);

export abstract class BaseRepository {
  private readonly cache = new Map<string, Database.Statement>();
  constructor(protected readonly db: Db) {}

  protected stmt(sql: string): Database.Statement {
    let s = this.cache.get(sql);
    if (!s) { s = this.db.prepare(sql); this.cache.set(sql, s); }
    return s;
  }

  /** Cached READ: reused while the database has not changed at all (any write, anywhere, invalidates it). See readCache.ts. */
  memo<T>(key: string, compute: () => T): T { return noCache() ? compute() : cachedRead(this.db, key, compute); }

  protected requireTx(operation: string): void { assertInTransaction(this.db, operation); }

  /**
   * Partial UPDATE restricted to a whitelist (camelCase key -> column). Table/column names come only
   * from code constants, values are always bound parameters.
   */
  protected patchRow(
    table: string, id: number, patch: object, columns: Record<string, string>,
    opts: { touch?: boolean; live?: boolean } = { touch: true, live: true },
  ): boolean {
    const p = patch as Record<string, unknown>;
    const sets: string[] = [];
    const params: Record<string, unknown> = { id };
    for (const [key, col] of Object.entries(columns)) {
      if (p[key] !== undefined) { sets.push(`${col} = @${key}`); params[key] = toSql(p[key]); }
    }
    if (!sets.length) return false;
    if (opts.touch !== false) { sets.push('updated_at = @now_'); params.now_ = nowIso(); }
    const where = `id = @id${opts.live !== false ? ' AND deleted_at IS NULL' : ''}`;
    return this.db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE ${where}`).run(params).changes > 0;
  }
}
