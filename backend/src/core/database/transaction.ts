import { AppError, mapSqliteError } from '../errors';
import type { Db } from './connection';

/** True if some caller already opened a transaction on this connection. */
export const inTransaction = (db: Db): boolean => db.inTransaction;

/** Guard used by every ledger/money write: compound operations MUST be inside one transaction. */
export function assertInTransaction(db: Db, operation: string): void {
  if (!db.inTransaction) {
    throw new AppError('TRANSACTION_REQUIRED', `${operation} must run inside TransactionManager.run()`, 500);
  }
}

const isPromiseLike = (v: unknown): boolean =>
  typeof v === 'object' && v !== null && typeof (v as { then?: unknown }).then === 'function';

/**
 * Single-connection unit of work. better-sqlite3 is synchronous, so repositories simply share the
 * same connection and automatically take part in the open transaction (no tx object to pass around).
 *  - Outermost call: BEGIN IMMEDIATE (takes the write lock up-front, no SQLITE_BUSY on upgrade).
 *  - Nested calls: become SAVEPOINTs, so a service may call another service's method safely.
 *  - Any throw rolls back everything; SQLite errors are translated to AppError.
 */
export class TransactionManager {
  constructor(private readonly db: Db) {}

  run<T>(fn: () => T): T {
    const wrapped = this.db.transaction(() => {
      const result = fn();
      if (isPromiseLike(result)) {
        throw new AppError('TRANSACTION_ASYNC', 'Transaction callbacks must be synchronous', 500);
      }
      return result;
    });
    try {
      return wrapped.immediate();
    } catch (e) {
      throw mapSqliteError(e);
    }
  }
}
