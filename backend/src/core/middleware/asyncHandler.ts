import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** Forwards sync throws and rejected promises to the central error handler (works on Express 4 and 5). */
export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => unknown): RequestHandler =>
  (req, res, next) => {
    Promise.resolve().then(() => fn(req, res, next)).catch(next);
  };
