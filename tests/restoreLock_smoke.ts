// Run: npx tsx tests/restoreLock_smoke.ts: a restore keeps THIS device's app lock and merges technicians (restoreMerge.ts), on the staged copy.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, type Db } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { mergeLocalLock, normalizeName } from '../backend/src/core/database/restoreMerge';
import { stageRestore } from '../backend/src/core/database/restore';
import { writeBackup } from '../backend/src/modules/settings/backupFormat';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '../backend/src/migrations');
let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-'));

function mk(name: string) {
  const key = crypto.randomBytes(32); const file = path.join(tmp, `${name}.db`);
  const h = openDatabase({ path: file, key }); migrate({ db: h.db, dir: migrationsDir, capabilities: h.capabilities });
  return { ...h, key, file };
}
const setS = (db: Db, k: string, v: string) => db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(k, v);
const getS = (db: Db, k: string) => (db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as { value: string } | undefined)?.value;
const tech = (db: Db, id: number, name: string, pin: string, active = 1) => db.prepare('INSERT INTO technicians (id, name, pin_hash, active) VALUES (?, ?, ?, ?)').run(id, name, pin, active);
const log = (db: Db, actor: number | null, name: string) => db.prepare(`INSERT INTO activity_log (actor_id, actor_name, action, method, path) VALUES (?, ?, 'x', 'POST', '/x')`).run(actor, name);
const techs = (db: Db) => db.prepare('SELECT id, name, pin_hash AS pin, active FROM technicians ORDER BY id').all() as Array<{ id: number; name: string; pin: string; active: number }>;
const logs = (db: Db) => db.prepare('SELECT actor_id AS id, actor_name AS name FROM activity_log ORDER BY id').all() as Array<{ id: number | null; name: string }>;

// normalization
assert.equal(normalizeName('  أَحْمَد  '), normalizeName('احمد')); assert.equal(normalizeName('إسلام'), normalizeName('اسلام'));
assert.equal(normalizeName('منى'), normalizeName('مني')); assert.equal(normalizeName('فاطمة'), normalizeName('فاطمه'));
assert.equal(normalizeName('علي ٢'), normalizeName('علي 2')); assert.equal(normalizeName('سامي  حسن'), normalizeName('سامي حسن'));
assert.notEqual(normalizeName('احمد'), normalizeName('محمد'));
t('normalizeName: trim, spaces, tashkeel, alef/ya/ta marbuta forms, Arabic digits');

// ---- scenario 1: lock values stay local; technicians merge; the log is remapped ----
const L = mk('local1'); const S = mk('backup1');
setS(L.db, 'pin_hash', 'LOCALPIN'); setS(L.db, 'pin_recovery_hash', 'LOCALREC'); setS(L.db, 'auto_lock_minutes', '5'); setS(L.db, 'lock_teaser', '0');
setS(S.db, 'pin_hash', 'BACKUPPIN'); setS(S.db, 'pin_recovery_hash', 'BACKUPREC'); setS(S.db, 'auto_lock_minutes', '30'); setS(S.db, 'lock_teaser', '1'); setS(S.db, 'shop_name', 'BACKUPSHOP');
tech(L.db, 1, 'أحمد', 'L-AHMED'); tech(L.db, 2, 'سامي', 'L-SAMI', 0); tech(L.db, 5, 'ليلى', 'L-LAILA');   // local-only: سامي (inactive) and ليلى
tech(S.db, 1, 'محمود', 'B-MAHMOUD');      // id 1 collides with the local احمد, but is a DIFFERENT person
tech(S.db, 2, 'احمد', 'B-AHMED');         // same person as local احمد, other spelling and another id
tech(S.db, 5, 'كريم', 'B-KARIM');         // id 5 collides with the local ليلى, different person
tech(S.db, 9, 'نورا', 'B-NORA');          // free id
log(S.db, 1, 'محمود'); log(S.db, 2, 'احمد'); log(S.db, 5, 'كريم'); log(S.db, 9, 'نورا'); log(S.db, null, 'المدير'); log(S.db, 77, 'محذوف');
const rep = mergeLocalLock(S.db, L.db);
assert.deepEqual(['pin_hash', 'pin_recovery_hash', 'auto_lock_minutes', 'lock_teaser'].map((k) => getS(S.db, k)), ['LOCALPIN', 'LOCALREC', '5', '0']);
assert.equal(getS(S.db, 'shop_name'), 'BACKUPSHOP');                                 // everything else is the backup's
t('settings: app-lock code, recovery key, auto-lock and lock-summary come from this device; other settings from the backup');
const T = techs(S.db);
const by = (name: string) => T.find((x) => x.name === name)!;
assert.equal(by('أحمد').pin, 'L-AHMED'); assert.equal(by('أحمد').id, 1);                // merged: local row, local code, local id
assert.equal(T.some((x) => x.name === 'احمد'), false);                              // not duplicated
assert.equal(by('سامي').pin, 'L-SAMI'); assert.equal(by('سامي').active, 0);          // local only: stays (and stays inactive)
assert.equal(by('ليلى').id, 5);
assert.equal(by('محمود').pin, 'B-MAHMOUD'); assert.equal(by('كريم').pin, 'B-KARIM');   // backup only: added with the backup's code
assert.equal(by('نورا').id, 9); assert.ok(by('محمود').id > 9 && by('كريم').id > 9 && by('محمود').id !== by('كريم').id);   // colliding ids got new ones
assert.equal(new Set(T.map((x) => x.id)).size, T.length); assert.equal(T.length, 6);
assert.deepEqual([rep.merged, rep.added, rep.localOnly, rep.renumbered], [1, 3, 2, 2]);
t('technicians: same name = local row and code; backup-only added with its code; local-only stays; colliding ids renumbered');
const lg = logs(S.db); const nm = (name: string) => lg.find((x) => x.name === name)!.id;
assert.equal(nm('احمد'), 1); assert.equal(nm('محمود'), by('محمود').id); assert.equal(nm('كريم'), by('كريم').id); assert.equal(nm('نورا'), 9);
assert.equal(nm('المدير'), null); assert.equal(nm('محذوف'), null);
for (const r of lg) if (r.id !== null) assert.equal(T.find((x) => x.id === r.id)!.name === 'أحمد' ? 'احمد' : T.find((x) => x.id === r.id)!.name, r.name);
t('activity_log: every actor_id points at the same person as before (merged to the local id), no orphans; an unknown id becomes the manager');
assert.equal((S.db.prepare('PRAGMA foreign_key_check').all() as unknown[]).length, 0);

// ---- scenario 2: this device has no lock; the backup had one ----
const L2 = mk('local2'); const S2 = mk('backup2');
setS(S2.db, 'pin_hash', 'BACKUPPIN'); setS(S2.db, 'pin_recovery_hash', 'BACKUPREC'); setS(S2.db, 'auto_lock_minutes', '30'); setS(S2.db, 'lock_teaser', '1');
tech(S2.db, 3, 'ياسر', 'B-YASER');
mergeLocalLock(S2.db, L2.db);
assert.deepEqual(['pin_hash', 'pin_recovery_hash', 'auto_lock_minutes', 'lock_teaser'].map((k) => getS(S2.db, k)), [undefined, undefined, undefined, undefined]);
assert.deepEqual(techs(S2.db).map((x) => x.name), ['ياسر']);
t('no lock on this device: the restored program has no lock either (the backup\'s code never turns on)');

// ---- scenario 3: ambiguous names ----
const L3 = mk('local3'); const S3 = mk('backup3');
tech(L3.db, 1, 'احمد', 'L1');
tech(S3.db, 4, 'أحمد', 'B1'); tech(S3.db, 6, 'إحمد', 'B2');    // two different backup technicians that normalize to the same name
log(S3.db, 4, 'أحمد'); log(S3.db, 6, 'إحمد');
mergeLocalLock(S3.db, L3.db);
const T3 = techs(S3.db); assert.equal(T3.length, 2);
assert.equal(T3.find((x) => x.name === 'احمد')!.pin, 'L1');                         // the lowest-id backup technician claims the local one
assert.equal(T3.find((x) => x.pin === 'B2')!.name, 'إحمد');                          // the other one stays a separate person
assert.deepEqual(logs(S3.db).map((x) => x.id), [1, T3.find((x) => x.pin === 'B2')!.id]);
t('two backup names that normalize the same: one-to-one only, nobody is merged twice or lost');
// exact-name priority and a case/name collision between a local-only and a backup-only person
const L4 = mk('local4'); const S4 = mk('backup4');
tech(L4.db, 1, 'Sami', 'L'); tech(S4.db, 8, 'sami', 'B'); tech(S4.db, 9, 'سامي', 'B3'); tech(L4.db, 2, 'سامي ', 'L2');
mergeLocalLock(S4.db, L4.db);
assert.equal(techs(S4.db).length, 2);
assert.equal(techs(S4.db).find((x) => x.pin === 'L')!.name, 'Sami'); assert.equal(techs(S4.db).find((x) => x.pin === 'L2')!.name, 'سامي ');
t('exact (case-insensitive) name is merged before the normalized match');

// ---- end to end through stageRestore (the same call every restore path makes) ----
const A = mk('e2e-backup'); setS(A.db, 'pin_hash', 'BACKUPPIN'); setS(A.db, 'shop_name', 'من النسخة'); tech(A.db, 2, 'منى', 'B-MONA'); log(A.db, 2, 'منى');
A.db.pragma('wal_checkpoint(TRUNCATE)'); A.close();
const msbak = path.join(tmp, 'backup-2026-10-10T10-00-00.msbak');
writeBackup({ dbPath: A.file, outPath: msbak, key: A.key, password: '4321', now: new Date('2026-10-10T10:00:00Z') });
const E = mk('e2e-local'); setS(E.db, 'pin_hash', 'LOCALPIN'); tech(E.db, 1, 'مني', 'L-MONA'); tech(E.db, 2, 'علي', 'L-ALI');
const dataDir = path.join(tmp, 'data'); fs.mkdirSync(dataDir);
stageRestore({ dataDir, backupFile: msbak, password: '4321', sourceName: 'x', sealKey: () => ({}) as never, migrationsDir, localDb: E.db });
const stagedDb = openDatabase({ path: path.join(dataDir, 'restore', 'shop.db'), key: A.key, readonly: true });
assert.equal(getS(stagedDb.db, 'pin_hash'), 'LOCALPIN'); assert.equal(getS(stagedDb.db, 'shop_name'), 'من النسخة');
assert.deepEqual(techs(stagedDb.db).map((x) => [x.id, x.name, x.pin]), [[1, 'مني', 'L-MONA'], [2, 'علي', 'L-ALI']]);
assert.deepEqual(logs(stagedDb.db), [{ id: 1, name: 'منى' }]); stagedDb.close();
t('stageRestore with the live database: lock + technicians merged inside the staged copy, live data untouched');
assert.equal(getS(E.db, 'pin_hash'), 'LOCALPIN'); assert.equal(techs(E.db).length, 2);
// no live database passed (or unreadable): plain replace, as before
const dataDir2 = path.join(tmp, 'data2'); fs.mkdirSync(dataDir2);
stageRestore({ dataDir: dataDir2, backupFile: msbak, password: '4321', sourceName: 'x', sealKey: () => ({}) as never, migrationsDir });
const p2 = openDatabase({ path: path.join(dataDir2, 'restore', 'shop.db'), key: A.key, readonly: true });
assert.equal(getS(p2.db, 'pin_hash'), 'BACKUPPIN'); p2.close();
const dead = mk('dead'); dead.close();
const dataDir3 = path.join(tmp, 'data3'); fs.mkdirSync(dataDir3);
stageRestore({ dataDir: dataDir3, backupFile: msbak, password: '4321', sourceName: 'x', sealKey: () => ({}) as never, migrationsDir, localDb: dead.db });
const p3 = openDatabase({ path: path.join(dataDir3, 'restore', 'shop.db'), key: A.key, readonly: true });
assert.equal(getS(p3.db, 'pin_hash'), 'BACKUPPIN'); p3.close();
t('without a usable live database (not passed / closed): the restore still works and takes the backup as it is');
E.close(); fs.rmSync(tmp, { recursive: true, force: true });
console.log(`restoreLock_smoke: ALL ${n} GROUPS PASSED`);
