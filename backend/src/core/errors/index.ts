export type ErrorCode =
  | 'VALIDATION_ERROR' | 'NOT_FOUND' | 'CONFLICT' | 'UNAUTHORIZED'
  | 'INSUFFICIENT_STOCK' | 'INSUFFICIENT_BALANCE' | 'OVERPAYMENT' | 'SUPPLIER_HAS_DEBT'
  | 'LEDGER_IMMUTABLE' | 'TRANSACTION_REQUIRED' | 'TRANSACTION_ASYNC'
  | 'KEY_MISSING' | 'KEY_UNAVAILABLE' | 'DB_KEY_INVALID' | 'DB_TOO_NEW' | 'MIGRATION_FAILED'
  | 'LICENSE_EXPIRED' | 'LICENSE_REQUIRED'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly status = 400,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** Translate SQLite constraint/trigger failures into domain errors (used by TransactionManager). */
export function mapSqliteError(e: unknown): AppError {
  if (e instanceof AppError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  if (msg.includes('LEDGER_IMMUTABLE')) return new AppError('LEDGER_IMMUTABLE', 'السجل المالي/المخزني لا يمكن تعديله أو حذفه', 409);
  if (msg.includes('PROFIT_OVERDRAW')) return new AppError('INSUFFICIENT_BALANCE', 'المبلغ أكبر من رصيد الأرباح', 409);
  if (msg.includes('CHECK constraint failed: quantity >= 0')) return new AppError('INSUFFICIENT_STOCK', 'الكمية المطلوبة أكبر من المتاح', 409);
  if (msg.includes('CHECK constraint failed: paid_amount')) return new AppError('OVERPAYMENT', 'المبلغ أكبر من المتبقي', 409);
  if (msg.includes('UNIQUE constraint failed')) return new AppError('CONFLICT', 'القيمة موجودة مسبقاً', 409, { raw: msg });
  if (msg.includes('FOREIGN KEY constraint failed')) return new AppError('CONFLICT', 'السجل مرتبط ببيانات أخرى', 409);
  if (msg.includes('CHECK constraint failed')) return new AppError('VALIDATION_ERROR', 'بيانات غير صالحة', 422, { raw: msg });
  return new AppError('INTERNAL_ERROR', 'خطأ داخلي في قاعدة البيانات', 500, { raw: msg });
}
