import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../core/errors';
import { ok } from '../../core/http/response';
import { LicenseError } from '../../core/license/license';
import type { LicenseService } from '../../core/license/licenseService';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { valid, validate } from '../../core/middleware/validate';

const S = {
  activate: { body: z.strictObject({ code: z.string({ error: 'كود التفعيل مطلوب' }).trim().min(10, 'كود التفعيل غير مكتمل').max(4000, 'كود التفعيل طويل جدًا') }) },
} as const;

/**
 * Mounted at /api/license (exempt from the license guard, otherwise an expired app could never be renewed).
 *  GET  /status    { state, message, deviceId, owner, expiresAt, daysLeft, activations }
 *  POST /activate  { code } → the new status; 422 with an Arabic reason when the code is wrong / for another device / expired
 */
export function createLicenseRouter(service: LicenseService): Router {
  const r = Router();
  r.get('/status', h((_req, res) => ok(res, service.refresh())));
  r.post('/activate', validate(S.activate), h((_req, res) => {
    const { body } = valid<typeof S.activate>(res);
    try { ok(res, service.activate(body.code)); }
    catch (e) { throw e instanceof LicenseError ? new AppError('VALIDATION_ERROR', e.message, 422) : e; }
  }));
  return r;
}
