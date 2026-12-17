import { Router } from 'express';
import { z } from 'zod';
import { ok } from '../../core/http/response';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { valid, validate } from '../../core/middleware/validate';
import { CloudBackupService } from './cloudBackup.service';
import { CloudError } from './cloudDrive';
import { AppError } from '../../core/errors';

const S = {
  connect: { body: z.strictObject({ password: z.string({ error: 'الرمز مطلوب' }).regex(/^[0-9٠-٩]{4}$/, 'الرمز يجب أن يكون 4 أرقام') }) },
  password: { body: z.strictObject({ password: z.string({ error: 'الرمز مطلوب' }).regex(/^[0-9٠-٩]{4}$/, 'الرمز يجب أن يكون 4 أرقام') }) },
  driveRestore: {
    params: z.strictObject({ id: z.string({ error: 'النسخة غير موجودة' }).min(1).max(200) }),
    body: z.strictObject({ pin: z.string({ error: 'الرقم السري مطلوب' }).min(1, 'الرقم السري مطلوب').max(16, 'الرقم السري غير صالح') }),
  },
  androidRestore: {
    params: z.strictObject({ id: z.string({ error: 'النسخة غير موجودة' }).min(1).max(200) }),
    body: z.strictObject({ pin: z.string({ error: 'الرقم السري مطلوب' }).min(1, 'الرقم السري مطلوب').max(16, 'الرقم السري غير صالح') }),
  },
} as const;

/** Mounted at /api/settings/cloud-backup (before /settings). A cloud failure is shown with its own reason, never the generic 500 text. */
export function createCloudBackupRouter(svc: CloudBackupService): Router {
  const r = Router();
  r.get('/', h((_req, res) => ok(res, svc.status())));
  r.post('/connect', validate(S.connect), h((_req, res) => { svc.connect(valid<typeof S.connect>(res).body.password); ok(res, svc.status()); }));
  /** Link the Google account only — the sign-in path. No backup password is asked for here: that belongs where a backup is written. */
  r.post('/link', h((_req, res) => { svc.link(); ok(res, svc.status()); }));
  /** Choose the 4-digit backup code for an account linked through sign-in (no code saved yet); the first copy follows at once. */
  r.post('/password', validate(S.password), h((_req, res) => { svc.setPassword(valid<typeof S.password>(res).body.password); ok(res, svc.status()); }));
  r.post('/run', h(async (_req, res) => {
    try { await svc.runNow(true, true); } catch (e) { if (e instanceof CloudError) throw new AppError('CONFLICT', e.message, 502); throw e; }
    ok(res, svc.status());
  }));
  r.delete('/connect', h(async (_req, res) => { await svc.disconnect(); ok(res, svc.status()); }));

  // Android backups in the same hidden Drive folder: listed here, restored through the same staged swap as a local backup.
  r.get('/android', h(async (_req, res) => {
    try { ok(res, await svc.listAndroid()); } catch (e) { if (e instanceof CloudError) throw new AppError('CONFLICT', e.message, 502); throw e; }
  }));
  r.post('/android/:id/restore', validate(S.androidRestore), h(async (_req, res) => {
    const { params, body } = valid<typeof S.androidRestore>(res);
    try { ok(res, await svc.restoreAndroid(params.id, body.pin)); } catch (e) { if (e instanceof CloudError) throw new AppError('CONFLICT', e.message, 502); throw e; }
    res.once('finish', () => svc.onRestoreStaged?.());                        // restart only after the answer reached the screen
  }));
  // Both kinds in one answer (the card's two lists, one refresh bar), and a restore path per kind.
  r.get('/backups', h(async (_req, res) => {
    try { ok(res, await svc.listDrive()); } catch (e) { if (e instanceof CloudError) throw new AppError('CONFLICT', e.message, 502); throw e; }
  }));
  r.post('/windows/:id/restore', validate(S.driveRestore), h(async (_req, res) => {
    const { params, body } = valid<typeof S.driveRestore>(res);
    try { ok(res, await svc.restoreWindows(params.id, body.pin)); } catch (e) { if (e instanceof CloudError) throw new AppError('CONFLICT', e.message, 502); throw e; }
    res.once('finish', () => svc.onRestoreStaged?.());
  }));
  return r;
}
