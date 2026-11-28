import { Router } from 'express';
import { z } from 'zod';
import { ok } from '../../core/http/response';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { valid, validate } from '../../core/middleware/validate';
import { CloudBackupService } from './cloudBackup.service';
import { CloudError } from './cloudDrive';
import { AppError } from '../../core/errors';

const S = { connect: { body: z.strictObject({ password: z.string({ error: 'الرمز مطلوب' }).regex(/^\d{4}$/, 'الرمز يجب أن يكون 4 أرقام') }) } } as const;

/** Mounted at /api/settings/cloud-backup (before /settings). A cloud failure is shown with its own reason, never the generic 500 text. */
export function createCloudBackupRouter(svc: CloudBackupService): Router {
  const r = Router();
  r.get('/', h((_req, res) => ok(res, svc.status())));
  r.post('/connect', validate(S.connect), h((_req, res) => { svc.connect(valid<typeof S.connect>(res).body.password); ok(res, svc.status()); }));
  r.post('/run', h(async (_req, res) => {
    try { await svc.runNow(true, true); } catch (e) { if (e instanceof CloudError) throw new AppError('CONFLICT', e.message, 502); throw e; }
    ok(res, svc.status());
  }));
  r.delete('/connect', h(async (_req, res) => { await svc.disconnect(); ok(res, svc.status()); }));
  return r;
}
