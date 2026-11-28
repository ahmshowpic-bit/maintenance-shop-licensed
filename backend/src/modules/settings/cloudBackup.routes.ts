import { Router } from 'express';
import { ok } from '../../core/http/response';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import type { CloudBackupService } from './cloudBackup.service';

/**
 * Mounted at /api/settings/cloud-backup (before /settings, behind the same staff guard: technicians are refused by the /settings rule).
 *  GET    /          status (state, lastSuccessAt, lastError, nextAttemptAt, changesPending)
 *  POST   /connect   { passphrase? }  first link needs it (4 digits or 8-64 chars); a re-link after "needs_reauth" may omit it
 *  POST   /run       back up now
 *  DELETE /connect   disconnect: revoke at Google, forget the token and the passphrase
 */
export function createCloudBackupRouter(svc: CloudBackupService): Router {
  const r = Router();
  r.get('/', h((_req, res) => ok(res, svc.status())));
  r.post('/connect', h(async (req, res) => { ok(res, await svc.connect((req.body as { passphrase?: unknown } | undefined)?.passphrase)); }));
  r.post('/run', h(async (_req, res) => { ok(res, await svc.run()); }));
  r.delete('/connect', h(async (_req, res) => { ok(res, await svc.disconnect()); }));
  return r;
}
