import fs from 'node:fs';
import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../../core/database/connection';
import { SettingsRepository } from '../../core/database/coreRepositories';
import { AppError } from '../../core/errors';
import { ok } from '../../core/http/response';
import { asyncHandler as h } from '../../core/middleware/asyncHandler';
import { valid, validate } from '../../core/middleware/validate';
import { BackupService, type BackupOptions } from './backup.service';

export const DEFAULT_SHOP_NAME = 'مدير صيانة المتخصص';
const KEYS = { shopName: 'shop_name', shopPhone: 'shop_phone', shopAddress: 'shop_address' } as const;

const text = (max: number, label: string) => z.string({ error: `${label} غير صالح` }).trim().max(max, `${label} طويل جداً (الحد ${max} حرفاً)`);
const name = z.string({ error: 'اسم الملف غير صالح' }).max(80);
const S = {
  update: { body: z.strictObject({ shopName: text(60, 'اسم المحل').min(1, 'اسم المحل مطلوب').optional(), shopPhone: text(40, 'الهاتف').optional(), shopAddress: text(200, 'العنوان').optional() })
    .refine((b) => Object.values(b).some((v) => v !== undefined), 'لا توجد حقول للتعديل') },
  create: { body: z.strictObject({ password: z.string({ error: 'كلمة المرور مطلوبة' }).min(1, 'كلمة المرور مطلوبة').max(200, 'كلمة المرور طويلة جداً') }) },
  restore: { params: z.strictObject({ name }), body: z.strictObject({ password: z.string({ error: 'كلمة المرور مطلوبة' }).min(1, 'كلمة المرور مطلوبة').max(200), confirm: z.literal(true, { error: 'يجب تأكيد الاسترجاع' }) }) },
  byName: { params: z.strictObject({ name }) },
  verify: { params: z.strictObject({ name }), body: z.strictObject({ password: z.string({ error: 'كلمة المرور مطلوبة' }).min(1, 'كلمة المرور مطلوبة').max(200) }) },
} as const;

/**
 * Mounted at /api/settings.
 *  GET  /                     { shopName, shopPhone, shopAddress, backup: { available, dir, lastBackupAt } }
 *  PUT  /                     shop details (any of shopName / shopPhone / shopAddress)
 *  GET  /backups              password-protected portable backups (.msbak), newest first
 *  POST /backups              { password } → new backup (database + its key, wrapped with the password)
 *  POST /backups/import       raw .msbak bytes as the body (copied from another PC / USB)
 *  POST /backups/:name/restore { password, confirm:true } → staged; the app restarts and swaps the database before opening it
 *  POST /backups/:name/verify { password } → proves the file is intact and the password right
 *  GET  /backups/:name/file   download (copy it to a USB stick / another PC)
 *  DELETE /backups/:name
 */
export function createSettingsModule(deps: { db: Db; backup?: BackupOptions }): { router: Router; settings: SettingsRepository; backup: BackupService | null } {
  const settings = new SettingsRepository(deps.db);
  const backup = deps.backup ? new BackupService(deps.db, deps.backup, settings) : null;
  const need = (): BackupService => { if (!backup) throw new AppError('INTERNAL_ERROR', 'النسخ الاحتياطي غير متاح في هذا الوضع', 503); return backup; };

  const current = () => ({
    shopName: settings.get(KEYS.shopName) || DEFAULT_SHOP_NAME, shopPhone: settings.get(KEYS.shopPhone) ?? '', shopAddress: settings.get(KEYS.shopAddress) ?? '',
    backup: { available: !!backup, canRestore: backup?.canRestore ?? false, dir: backup?.dir ?? null, lastBackupAt: settings.get('last_backup_at') ?? null },
  });

  const r = Router();
  r.get('/', h((_req, res) => ok(res, current())));
  r.put('/', validate(S.update), h((_req, res) => {
    const { body } = valid<typeof S.update>(res);
    for (const [k, col] of Object.entries(KEYS)) { const v = body[k as keyof typeof KEYS]; if (v !== undefined) settings.set(col, v); }
    ok(res, current());
  }));
  r.get('/backups', h((_req, res) => ok(res, need().list())));
  r.post('/backups', validate(S.create), h((_req, res) => ok(res, need().create(valid<typeof S.create>(res).body.password), {}, 201)));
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
  return { router: r, settings, backup };
}
