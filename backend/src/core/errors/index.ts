export type ErrorCode =
  | 'VALIDATION_ERROR' | 'NOT_FOUND' | 'CONFLICT' | 'UNAUTHORIZED'
  | 'INSUFFICIENT_STOCK' | 'INSUFFICIENT_BALANCE' | 'OVERPAYMENT' | 'SUPPLIER_HAS_DEBT'
  | 'LEDGER_IMMUTABLE' | 'TRANSACTION_REQUIRED' | 'TRANSACTION_ASYNC'
  | 'KEY_MISSING' | 'KEY_UNAVAILABLE' | 'DB_KEY_INVALID' | 'DB_TOO_NEW' | 'MIGRATION_FAILED'
  | 'LICENSE_EXPIRED' | 'LICENSE_REQUIRED' | 'FEATURE_LOCKED'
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
  if (msg.includes('LEDGER_IMMUTABLE')) return new AppError('LEDGER_IMMUTABLE', 'لا يمكن تعديل السجل المالي أو المخزني أو حذفه.', 409);
  if (msg.includes('PROFIT_OVERDRAW')) return new AppError('INSUFFICIENT_BALANCE', 'المبلغ أكبر من رصيد الأرباح.', 409);
  if (msg.includes('CHECK constraint failed: quantity >= 0')) return new AppError('INSUFFICIENT_STOCK', 'الكمية المطلوبة أكبر من المتاح.', 409);
  if (msg.includes('CHECK constraint failed: paid_amount')) return new AppError('OVERPAYMENT', 'المبلغ أكبر من المبلغ المتبقي.', 409);
  if (msg.includes('UNIQUE constraint failed')) return new AppError('CONFLICT', 'هذه القيمة موجودة مسبقًا.', 409);
  if (msg.includes('FOREIGN KEY constraint failed')) return new AppError('CONFLICT', 'هذا السجل مرتبط ببيانات أخرى.', 409);
  if (msg.includes('CHECK constraint failed')) return new AppError('VALIDATION_ERROR', 'البيانات غير صالحة. راجع القيم وحاول مرة أخرى.', 422);
  return new AppError('INTERNAL_ERROR', 'تعذّر إتمام العملية. حاول مرة أخرى، وإذا تكرر الخطأ أعد تشغيل البرنامج.', 500);
}
