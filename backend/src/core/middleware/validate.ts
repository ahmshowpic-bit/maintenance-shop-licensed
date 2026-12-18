import type { RequestHandler, Response } from 'express';
import { z, ZodError, type ZodType } from 'zod';
import { AppError } from '../errors';

export interface RequestSchemas { params?: ZodType; query?: ZodType; body?: ZodType }
/** Parsed (and coerced/defaulted) request parts, typed from the schemas. */
export type Valid<S extends RequestSchemas> = { [K in keyof S]: S[K] extends ZodType ? z.infer<S[K]> : never };

const ARABIC = /[\u0600-\u06FF]/;
export const VALIDATION_TEXT = 'البيانات غير صالحة. راجع الحقول وحاول مرة أخرى.';
/** Library validation text is English and technical: only our own Arabic messages reach the customer. */
export const zodDetails = (e: ZodError): Array<{ path: string; message: string }> =>
  e.issues.map((i) => ({ path: i.path.join('.'), message: ARABIC.test(i.message) ? i.message : VALIDATION_TEXT }));

export function toValidationError(e: ZodError): AppError {
  const details = zodDetails(e);
  return new AppError('VALIDATION_ERROR', details[0]?.message ?? VALIDATION_TEXT, 422, details);
}

/**
 * Validates params/query/body with Zod BEFORE the controller runs.
 * Express 5 makes req.query read-only, so results go to res.locals.valid; read them with valid<typeof schemas>(res).
 */
export function validate<S extends RequestSchemas>(schemas: S): RequestHandler {
  return (req, res, next) => {
    try {
      const out: Record<string, unknown> = {};
      if (schemas.params) out.params = schemas.params.parse(req.params);
      if (schemas.query) out.query = schemas.query.parse(req.query);
      if (schemas.body) out.body = schemas.body.parse(req.body ?? {});
      res.locals.valid = out;
      next();
    } catch (e) {
      next(e instanceof ZodError ? toValidationError(e) : e);
    }
  };
}

export const valid = <S extends RequestSchemas>(res: Response): Valid<S> => res.locals.valid as Valid<S>;
