import crypto from 'node:crypto';
import type { RequestHandler } from 'express';
import { AppError } from '../errors';

/**
 * Session-token guard. Electron's main process generates a random token at every launch and hands it ONLY to the
 * renderer through preload; any other program on the machine that finds the port still gets 401.
 * Both sides are hashed first so the comparison is constant-time regardless of length.
 */
export function sessionTokenGuard(token: string): RequestHandler {
  if (token.length < 16) throw new Error('session token must be at least 16 characters');
  const expected = crypto.createHash('sha256').update(token).digest();
  return (req, _res, next) => {
    const m = /^Bearer (.+)$/.exec(req.header('authorization') ?? '');
    const got = crypto.createHash('sha256').update(m?.[1] ?? '').digest();
    if (m && crypto.timingSafeEqual(got, expected)) return next();
    next(new AppError('UNAUTHORIZED', 'انتهت الجلسة. أعد فتح البرنامج.', 401));
  };
}
