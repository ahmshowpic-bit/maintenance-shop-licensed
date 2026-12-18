import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError, mapSqliteError } from './index';
import { toValidationError } from '../middleware/validate';

export interface ErrorLogger { error(obj: unknown, msg?: string): void }

export const notFoundHandler: RequestHandler = (req, res) => {
  res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'الطلب غير موجود. حدّث البرنامج وحاول مرة أخرى.' } });
};

const isBodyParseError = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && (e as { type?: unknown }).type === 'entity.parse.failed';
const isSqliteError = (e: unknown): e is Error => {
  const code = (e as { code?: unknown } | null)?.code;
  return e instanceof Error && typeof code === 'string' && code.startsWith('SQLITE_');
};

/** Last middleware. Turns ANY thrown value into the standard error envelope and never lets the process die. */
export function createErrorHandler(logger?: ErrorLogger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    let e: AppError;
    if (err instanceof AppError) e = err;
    else if (err instanceof ZodError) e = toValidationError(err);
    else if (isBodyParseError(err)) e = new AppError('VALIDATION_ERROR', 'تعذّرت قراءة البيانات المرسلة. حاول مرة أخرى.', 400);
    else if (isSqliteError(err)) e = mapSqliteError(err);
    else e = new AppError('INTERNAL_ERROR', 'حدث خطأ غير متوقع. حاول مرة أخرى، وإذا تكرر الخطأ أعد تشغيل البرنامج.', 500);

    if (e.status >= 500) logger?.error({ err, method: req.method, url: req.originalUrl }, 'request failed');
    if (res.headersSent) return;
    res.status(e.status).json({
      success: false,
      // 5xx: never expose internals to the UI (they go to the log file instead)
      error: { code: e.code, message: e.message, ...(e.details !== undefined && e.status < 500 ? { details: e.details } : {}) },
    });
  };
}
