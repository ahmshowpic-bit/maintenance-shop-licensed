/**
 * Async database abstraction for the Android (Capacitor) port.
 * The desktop backend is synchronous over better-sqlite3; on Android the SQLCipher plugin is async.
 * This interface is the port target: repositories/services are converted to `await` these calls.
 * Two implementations: NodeADb (better-sqlite3, used by the Node test harness) and the
 * Capacitor SQLCipher adapter (device). SQL semantics, transactions and error mapping stay identical.
 */
import { AppError, mapSqliteError } from '../errors';

export interface RunResult { changes: number; lastId: number }

/** Minimal async connection. `txDepth` is maintained by AsyncTxManager (single serialized writer). */
export interface ADb {
  readonly txDepth: number;
  exec(sql: string): Promise<void>;
  run(sql: string, ...args: unknown[]): Promise<RunResult>;
  get<T = unknown>(sql: string, ...args: unknown[]): Promise<T | undefined>;
  all<T = unknown>(sql: string, ...args: unknown[]): Promise<T[]>;
  pragma(s: string): Promise<void>;
}

const NAME_RE = /^[@:$][A-Za-z_][A-Za-z0-9_]*/;

/**
 * Converts better-sqlite3-style binding to positional `?`:
 *  - named (`@x`, `:x`, `$x`) with a single object argument -> repeated `?` in order of appearance
 *  - positional `?` with varargs/array -> unchanged count, flattened values
 * Quoted strings, quoted identifiers and comments are never touched.
 * Booleans/undefined are coerced like the desktop toSql helper.
 */
export function normalizeParams(sql: string, args: unknown[]): { sql: string; values: unknown[] } {
  const coerce = (v: unknown): unknown => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);
  if (args.length === 0) return { sql, values: [] };
  const isBag = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array);
  // Mixed form (used by desktop search queries): a named bag followed by positional values.
  const bag = isBag(args[0]) ? args[0] : null;
  const flat: unknown[] = bag ? args.slice(1) : (args.length === 1 && Array.isArray(args[0]) ? (args[0] as unknown[]) : args);
  let flatIdx = 0;

  let out = '';
  const values: unknown[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i]!;
    // string literal
    if (c === "'") {
      let j = i + 1;
      while (j < n && sql[j] !== "'") j++;
      out += sql.slice(i, j + 1); i = j + 1; continue;
    }
    // quoted identifier
    if (c === '"' || c === '`') {
      let j = i + 1;
      while (j < n && sql[j] !== c) j++;
      out += sql.slice(i, j + 1); i = j + 1; continue;
    }
    if (c === '[') { let j = i + 1; while (j < n && sql[j] !== ']') j++; out += sql.slice(i, j + 1); i = j + 1; continue; }
    // comments
    if (c === '-' && sql[i + 1] === '-') { let j = i; while (j < n && sql[j] !== '\n') j++; out += sql.slice(i, j); i = j; continue; }
    if (c === '/' && sql[i + 1] === '*') { const j = sql.indexOf('*/', i + 2); const end = j < 0 ? n : j + 2; out += sql.slice(i, end); i = end; continue; }
    // named parameter
    if (c === '@' || c === '$' || c === ':') {
      const m = NAME_RE.exec(sql.slice(i));
      if (m && bag) {
        const key = m[0].slice(1);
        if (!(key in bag)) throw new AppError('INTERNAL_ERROR', `missing value for parameter ${m[0]}`, 500);
        out += '?'; values.push(coerce(bag[key])); i += m[0].length; continue;
      }
    }
    if (c === '?' && flatIdx < flat.length) { values.push(coerce(flat[flatIdx++])); out += '?'; i++; continue; }
    out += c; i++;
  }
  // Positional pass-through: keep any values not consumed by placeholders (desktop parity).
  while (flatIdx < flat.length) values.push(coerce(flat[flatIdx++]));
  return { sql: out, values };
}

/** Guard used by every ledger/money write: compound operations MUST be inside one transaction. */
export function assertInAsyncTransaction(db: ADb, operation: string): void {
  if (db.txDepth <= 0) {
    throw new AppError('TRANSACTION_REQUIRED', `${operation} must run inside AsyncTxManager.run()`, 500);
  }
}

/**
 * Single-connection async unit of work. All connection use is serialized through one promise queue,
 * which preserves the desktop's single-connection semantics:
 *  - Outermost call: BEGIN IMMEDIATE (write lock up-front, no SQLITE_BUSY on upgrade).
 *  - Nested calls: SAVEPOINTs, so a service may call another service's method safely.
 *  - Any throw rolls back everything; SQLite errors are translated to AppError.
 */
const managers = new WeakMap<object, AsyncTxManager>();

/**
 * The transaction manager for one connection. Shared, not per call: a merge that runs inside another unit of work joins it
 * as a savepoint instead of opening a second transaction on the same connection.
 */
export function txFor(db: ADb): AsyncTxManager {
  const key = db as unknown as object;
  let manager = managers.get(key);
  if (!manager) {
    manager = new AsyncTxManager(db as ADb & { txDepth: number });
    managers.set(key, manager);
  }
  return manager;
}

export class AsyncTxManager {
  private depth = 0;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly db: ADb & { txDepth: number }) {}

  /** Serialize every raw operation too, so statements never interleave across transactions. */
  enqueue<T>(op: () => Promise<T>): Promise<T> {
    const p = this.chain.then(op);
    this.chain = p.catch(() => undefined);
    return p;
  }

  run<T>(fn: () => Promise<T>): Promise<T> {
    // Nested calls execute inline: re-enqueueing onto the chain the outer call is blocking would deadlock.
    if (this.depth > 0) return this.runLevel(fn);
    return this.enqueue(() => this.runLevel(fn));
  }

  private async runLevel<T>(fn: () => Promise<T>): Promise<T> {
      const level = this.depth;
      if (level === 0) await this.db.exec('BEGIN IMMEDIATE');
      else await this.db.exec(`SAVEPOINT sp_${level}`);
      this.depth = level + 1;
      (this.db as { txDepth: number }).txDepth = this.depth;
      try {
        const result = await fn();
        if (level === 0) await this.db.exec('COMMIT');
        else await this.db.exec(`RELEASE sp_${level}`);
        return result;
      } catch (e) {
        if (level === 0) { await this.db.exec('ROLLBACK').catch(() => undefined); }
        else {
          await this.db.exec(`ROLLBACK TO sp_${level}`).catch(() => undefined);
          await this.db.exec(`RELEASE sp_${level}`).catch(() => undefined);
        }
        throw mapSqliteError(e);
      } finally {
        this.depth = level;
        (this.db as { txDepth: number }).txDepth = level;
      }
  }

}
