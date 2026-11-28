import type { RequestHandler } from 'express';
import { AppError } from '../errors';
import type { LicenseService } from '../license/licenseService';

const READ = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Still allowed when the license is expired: creating/verifying a backup, so the owner can always save the data. */
const BACKUP_OK = /^\/settings\/backups(\/[^/]+\/verify)?$/;
/** The Google Drive backup stays usable too (status, back up now, connect / disconnect): the owner can always save his data. */
const CLOUD_OK = /^\/settings\/cloud-backup(\/(run|connect))?$/;
/** Also allowed: unlocking the app lock (PIN / recovery key). Otherwise an expired license plus a PIN would lock the owner out of his own data. */
const UNLOCK_OK = /^\/settings\/pin\/(verify|recover)$/;

/**
 * Runs after the session-token guard. Active license: everything passes. Expired license (or a clock set back):
 * read-only mode. No usable license at all: everything except /license is refused.
 */
export function licenseGuard(service: Pick<LicenseService, 'status'>): RequestHandler {
  return (req, _res, next) => {
    if (req.path === '/license' || req.path.startsWith('/license/')) return next();
    const s = service.status();
    if (s.state === 'active') return next();
    if (s.state === 'expired' || s.state === 'clock') {
      if (READ.has(req.method) || (req.method === 'POST' && (BACKUP_OK.test(req.path) || UNLOCK_OK.test(req.path))) || ((req.method === 'POST' || req.method === 'DELETE') && CLOUD_OK.test(req.path))) return next();
      return next(new AppError('LICENSE_EXPIRED', s.message, 403));
    }
    next(new AppError('LICENSE_REQUIRED', s.message, 403));
  };
}
