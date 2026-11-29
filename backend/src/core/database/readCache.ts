import type Database from 'better-sqlite3-multiple-ciphers';
import type { Db } from './connection';

/**
 * In-memory cache of READ results (summaries, dashboard, forecast, capital facts) that is exact by construction.
 *
 * A result is valid only while the database has not changed. "Changed" is SQLite's own counter of rows inserted / updated / deleted on this
 * connection (total_changes(), which also counts what triggers do and what a restore, an import, a settings or license-table write does),
 * so ANY write from ANY route invalidates every entry; there is no list of routes to keep in sync. A rolled-back write only over-invalidates.
 * Keys carry everything else a result depends on (period, month, the Cairo day) so a new day never serves yesterday's numbers.
 * The process owns the only connection; a restore replaces the file and restarts the app, which starts with an empty cache.
 */
class ReadCache {
  private readonly version: Database.Statement;
  private readonly entries = new Map<string, { v: number; value: unknown }>();
  constructor(db: Db) { this.version = db.prepare('SELECT total_changes() AS v'); }

  get<T>(key: string, compute: () => T): T {
    const v = (this.version.get() as { v: number }).v;
    const hit = this.entries.get(key);
    if (hit && hit.v === v) return structuredClone(hit.value) as T;
    const value = compute();
    const after = (this.version.get() as { v: number }).v;
    if (after === v) {                                   // computing wrote nothing (it never should); otherwise do not keep it
      if (this.entries.size >= 200) this.entries.delete(this.entries.keys().next().value as string);
      this.entries.set(key, { v, value: structuredClone(value) });
    }
    return value;
  }
}

const caches = new WeakMap<Db, ReadCache>();
export function cachedRead<T>(db: Db, key: string, compute: () => T): T {
  let c = caches.get(db);
  if (!c) { c = new ReadCache(db); caches.set(db, c); }
  return c.get(key, compute);
}
export const noCache = (): boolean => process.env.FM_NO_READ_CACHE === '1';      // test / diagnostic switch: every read recomputes
