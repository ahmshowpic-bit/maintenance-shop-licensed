import fs from 'node:fs';
import { Router, type Response } from 'express';
import { z } from 'zod';
import type { Db } from '../../core/database/connection';
import { SettingsRepository } from '../../core/database/coreRepositories';
import { AppError } from '../../core/errors';
import { ok } from '../../core/http/response';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { valid, validate } from '../../core/middleware/validate';
import { BackupService, PASSWORD_PATTERN, type BackupOptions } from './backup.service';
import { PinService } from './pin.service';
import { StaffService, type Actor } from './staff.service';

export const DEFAULT_SHOP_NAME = 'AHMED FIX PRO';
const KEYS = { shopName: 'shop_name', shopPhone: 'shop_phone', shopAddress: 'shop_address' } as const;

const text = (max: number, label: string) => z.string({ error: `${label} غير صالح` }).trim().max(max, `${label} طويل جدًا (الحد ${max} حرفًا)`);
const name = z.string({ error: 'اسم الملف غير صالح' }).max(80);
const pin = z.string({ error: 'الرمز مطلوب' }).regex(/^\d{4}$/, 'الرمز يجب أن يكون 4 أرقام');
const AUTO_LOCK_CHOICES = [0, 5, 10, 15, 30, 60];
const techName = z.string({ error: 'اسم الفني مطلوب' }).trim().min(1, 'اسم الفني مطلوب').max(40, 'اسم الفني طويل جدًا (الحد 40 حرفًا)');
/** Owner's decision (29 Nov 2026): the local backup password is exactly 4 digits, for creating, verifying and restoring. Same pattern and message as backup.service.ts. */
const BACKUP_PASSWORD = z.string({ error: 'كلمة المرور مطلوبة' }).regex(PASSWORD_PATTERN, 'كلمة المرور يجب أن تكون 4 أرقام فقط');
const S = {
  update: { body: z.strictObject({ shopName: text(60, 'اسم المحل').min(1, 'اسم المحل مطلوب').optional(), shopPhone: text(40, 'الهاتف').optional(), shopAddress: text(200, 'العنوان').optional(),
    autoLockMinutes: z.number({ error: 'مدة القفل التلقائي غير صالحة' }).refine((v) => AUTO_LOCK_CHOICES.includes(v), 'مدة القفل التلقائي غير صالحة').optional(),
    lockTeaser: z.boolean({ error: 'قيمة غير صالحة' }).optional() })
    .refine((b) => Object.values(b).some((v) => v !== undefined), 'لا توجد حقول للتعديل') },
  create: { body: z.strictObject({ password: BACKUP_PASSWORD }) },
  restore: { params: z.strictObject({ name }), body: z.strictObject({ password: BACKUP_PASSWORD, confirm: z.literal(true, { error: 'يجب تأكيد الاسترجاع' }) }) },
  pinVerify: { body: z.strictObject({ pin: pin }) },
  pinSet: { body: z.strictObject({ pin: pin, currentPin: pin.optional() }) },
  pinRecover: { body: z.strictObject({ recoveryKey: z.string({ error: 'مفتاح الاسترجاع مطلوب' }).trim().min(1, 'مفتاح الاسترجاع مطلوب').max(64) }) },
  byName: { params: z.strictObject({ name }) },
  login: { body: z.strictObject({ who: z.union([z.literal('manager'), z.number().int().positive()], { error: 'اختر الشخص أولاً' }), pin: pin }) },
  staffCreate: { body: z.strictObject({ name: techName, pin: pin }) },
  staffUpdate: { params: z.strictObject({ id: z.coerce.number().int().positive() }), body: z.strictObject({ name: techName.optional(), pin: pin.optional(), active: z.boolean().optional() })
    .refine((b) => Object.values(b).some((v) => v !== undefined), 'لا توجد حقول للتعديل') },
  activity: { query: z.object({ actor: z.string().max(60).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }) },
  verify: { params: z.strictObject({ name }), body: z.strictObject({ password: BACKUP_PASSWORD }) },
} as const;

/**
 * Mounted at /api/settings.
 *  GET  /                     { shopName, shopPhone, shopAddress, backup: { available, dir, lastBackupAt } }
 *  PUT  /                     shop details (any of shopName / shopPhone / shopAddress)
 *  POST /pin/verify           { pin } → unlock (4 digits; 5 misses pause 30 s)
 *  PUT  /pin                  { pin, currentPin? } → enable / change the 4-digit lock; answers a one-time { recoveryKey }
 *  POST /pin/disable          { pin } → remove the lock
 *  POST /pin/recover          { recoveryKey } → forgot the PIN: remove the lock
 *  GET  /auth/people          the names offered on the lock screen (no secrets)
 *  POST /auth/login           { who: 'manager' | technicianId, pin } → { token, role, name, alert } (the token goes back as the x-actor header)
 *  POST /auth/guest           technician without a PIN (only while no technician is registered)
 *  POST /auth/logout          ends the session
 *  GET  /lock-info            { teaser, ready, late } counts only, shown on the lock screen
 *  GET  /shift-summary        what today looked like (money only for the manager)
 *  GET|POST /staff, PUT /staff/:id, GET /staff/activity    technicians + who-did-what (manager only; enforced by StaffService.guard)
 *  GET  /backups              password-protected portable backups (.msbak), newest first
 *  POST /backups              { password } → new backup (database + its key, wrapped with the password)
 *  POST /backups/import       raw .msbak bytes as the body (copied from another PC / USB)
 *  POST /backups/:name/restore { password, confirm:true } → staged; the app restarts and swaps the database before opening it
 *  POST /backups/:name/verify { password } → proves the file is intact and the password right
 *  GET  /backups/:name/file   download (copy it to a USB stick / another PC)
 *  DELETE /backups/:name
 */
export function createSettingsModule(deps: { db: Db; backup?: BackupOptions }): { router: Router; settings: SettingsRepository; backup: BackupService | null; staff: StaffService } {
  const settings = new SettingsRepository(deps.db);
  const pinLock = new PinService(settings);
  const staff = new StaffService(deps.db, settings, pinLock);
  const who = (res: Response): Actor => (res.locals.actor as Actor | undefined) ?? { role: 'manager', id: null, name: 'المدير' };
  const backup = deps.backup ? new BackupService(deps.db, deps.backup, settings) : null;
  const need = (): BackupService => { if (!backup) throw new AppError('INTERNAL_ERROR', 'النسخ الاحتياطي غير متاح في هذا الوضع', 503); return backup; };

  const current = () => ({
    shopName: settings.get(KEYS.shopName) || DEFAULT_SHOP_NAME, shopPhone: settings.get(KEYS.shopPhone) ?? '', shopAddress: settings.get(KEYS.shopAddress) ?? '',
    pinEnabled: pinLock.enabled,
    autoLockMinutes: Number(settings.get('auto_lock_minutes') ?? 0), lockTeaser: (settings.get('lock_teaser') ?? '1') !== '0',
    backup: { available: !!backup, canRestore: backup?.canRestore ?? false, dir: backup?.dir ?? null, lastBackupAt: settings.get('last_backup_at') ?? null },
  });

  const r = Router();
  r.get('/', h((_req, res) => ok(res, current())));
  r.put('/', validate(S.update), h((_req, res) => {
    const { body } = valid<typeof S.update>(res);
    for (const [k, col] of Object.entries(KEYS)) { const v = body[k as keyof typeof KEYS]; if (v !== undefined) settings.set(col, v); }
    if (body.autoLockMinutes !== undefined) settings.set('auto_lock_minutes', String(body.autoLockMinutes));
    if (body.lockTeaser !== undefined) settings.set('lock_teaser', body.lockTeaser ? '1' : '0');
    ok(res, current());
  }));
  r.post('/pin/verify', validate(S.pinVerify), h((_req, res) => ok(res, pinLock.verify(valid<typeof S.pinVerify>(res).body.pin))));
  r.put('/pin', validate(S.pinSet), h((_req, res) => { const { body } = valid<typeof S.pinSet>(res); ok(res, pinLock.set(body.pin, body.currentPin)); }));
  r.post('/pin/disable', validate(S.pinVerify), h((_req, res) => { const out = pinLock.disable(valid<typeof S.pinVerify>(res).body.pin); staff.clearSessions(); ok(res, out); }));
  r.post('/pin/recover', validate(S.pinRecover), h((_req, res) => { const out = pinLock.recover(valid<typeof S.pinRecover>(res).body.recoveryKey); staff.clearSessions(); ok(res, out); }));
  r.get('/auth/people', h((_req, res) => ok(res, staff.people())));
  r.post('/auth/login', validate(S.login), h((_req, res) => { const { body } = valid<typeof S.login>(res); ok(res, staff.login(body.who, body.pin)); }));
  r.post('/auth/guest', h((_req, res) => ok(res, staff.guest())));
  r.post('/auth/logout', h((req, res) => { staff.logout(req.header('x-actor')); ok(res, { ok: true }); }));
  r.get('/lock-info', h((_req, res) => ok(res, { shopName: settings.get(KEYS.shopName) || DEFAULT_SHOP_NAME, ...staff.lockInfo() })));
  r.get('/shift-summary', h((_req, res) => ok(res, staff.shiftSummary(who(res)))));
  r.get('/staff', h((_req, res) => ok(res, staff.list())));
  r.post('/staff', validate(S.staffCreate), h((_req, res) => { const { body } = valid<typeof S.staffCreate>(res); ok(res, staff.create(body.name, body.pin), {}, 201); }));
  r.get('/staff/activity', validate(S.activity), h((_req, res) => { const { query } = valid<typeof S.activity>(res); ok(res, staff.activity({ actor: query.actor, limit: query.limit })); }));
  r.put('/staff/:id', validate(S.staffUpdate), h((_req, res) => { const { params, body } = valid<typeof S.staffUpdate>(res); ok(res, staff.update(params.id, body)); }));
  r.get('/backups', h((_req, res) => ok(res, need().list())));
  r.post('/backups', validate(S.create), h(async (_req, res) => ok(res, await need().create(valid<typeof S.create>(res).body.password), {}, 201)));
  r.post('/backups/import', h(async (req, res) => {
    const len = Number(req.headers['content-length']);
    ok(res, await need().importFile(req, Number.isFinite(len) ? len : null), {}, 201);
  }));
  r.post('/backups/:name/restore', validate(S.restore), h((_req, res) => {
    const { params, body } = valid<typeof S.restore>(res);
    const svc = need();
    ok(res, svc.restore(params.name, body.password));
    res.once('finish', () => svc.onRestoreStaged?.());                         // restart only after the answer reached the screen
  }));
  r.post('/backups/:name/verify', validate(S.verify), h((_req, res) => {
    const { params, body } = valid<typeof S.verify>(res);
    ok(res, need().verify(params.name, body.password));
  }));
  r.get('/backups/:name/file', validate(S.byName), h((_req, res) => {
    const p = need().filePath(valid<typeof S.byName>(res).params.name);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${valid<typeof S.byName>(res).params.name}"`);
    fs.createReadStream(p).pipe(res);
  }));
  r.delete('/backups/:name', validate(S.byName), h((_req, res) => { need().remove(valid<typeof S.byName>(res).params.name); ok(res, { deleted: true }); }));
  return { router: r, settings, backup, staff };
}
