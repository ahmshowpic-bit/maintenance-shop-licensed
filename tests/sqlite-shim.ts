// Test-only adapter: exposes the better-sqlite3 surface we use on top of node:sqlite (Node >= 22.5).
import { DatabaseSync } from 'node:sqlite';
export class ShimDb {
  private d = new DatabaseSync(':memory:');
  inTransaction = false;
  private depth = 0;
  prepare(sql: string) {
    const s = this.d.prepare(sql);
    return {
      run: (...a: any[]) => { const r = s.run(...a); return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) }; },
      get: (...a: any[]) => s.get(...a), all: (...a: any[]) => s.all(...a),
    };
  }
  exec(sql: string) { this.d.exec(sql); return this; }
  pragma(s: string): unknown {
    if (/foreign_key_check/.test(s)) return this.d.prepare('PRAGMA foreign_key_check').all();
    this.d.exec(`PRAGMA ${s}`); return [];
  }
  transaction<F extends (...a: any[]) => any>(fn: F) {
    const make = () => (...args: any[]) => {
      const outer = this.depth === 0; const sp = `sp${this.depth}`;
      this.d.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`); this.depth++; this.inTransaction = true;
      try {
        const r = fn(...args);
        this.depth--; this.d.exec(outer ? 'COMMIT' : `RELEASE ${sp}`); this.inTransaction = this.depth > 0; return r;
      } catch (e) {
        this.depth--; this.d.exec(outer ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`); this.inTransaction = this.depth > 0; throw e;
      }
    };
    const f: any = make(); f.immediate = make(); return f as F & { immediate: F };
  }
  close() { this.d.close(); return this; }
}
