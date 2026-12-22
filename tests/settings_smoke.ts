// Run: npx tsx tests/settings_smoke.ts — settings + password-protected portable backup, on a real encrypted database.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../backend/src/app';
import { buildContainer } from '../backend/src/container';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { extractBackup, readBackupHeader, writeBackup } from '../backend/src/modules/settings/backupFormat';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-test-'));
const dbPath = path.join(tmp, 'data', 'shop.db');
const key = crypto.randomBytes(32);
const app0 = openDatabase({ path: dbPath, key });
migrate({ db: app0.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app0.capabilities });
const db = app0.db;
const backupDir = path.join(tmp, 'data', 'backups');
const c = buildContainer({ db, capabilities: app0.capabilities, backup: { dbPath, dir: backupDir, key } });
const server = createApp({ routers: c.routers, logger: { error: () => {} } }).listen(0);
const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

type Res = { status: number; body: any };
async function api(method: string, url: string, body?: unknown): Promise<Res> {
  const r = await fetch(root + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.success, true); return r.body.data; };
const fail = (r: Res, status: number, code: string) => { assert.equal(r.status, status, JSON.stringify(r.body)); assert.equal(r.body.error.code, code, JSON.stringify(r.body)); };
let passed = 0; const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };

// ---------- shop details ----------
let s = ok(await api('GET', '/settings'));
assert.equal(s.shopName, 'AHMED FIX PRO'); assert.equal(s.pinEnabled, false); assert.equal(s.shopPhone, ''); assert.deepEqual(s.backup, { available: true, canRestore: false, dir: backupDir, lastBackupAt: null });
s = ok(await api('PUT', '/settings', { shopName: '  ورشة النور  ', shopPhone: '0100 000 0000' }));
assert.equal(s.shopName, 'ورشة النور'); assert.equal(s.shopPhone, '0100 000 0000');
s = ok(await api('PUT', '/settings', { shopAddress: 'القاهرة' }));
assert.deepEqual([s.shopName, s.shopAddress], ['ورشة النور', 'القاهرة']);                 // untouched fields stay
fail(await api('PUT', '/settings', {}), 422, 'VALIDATION_ERROR');
fail(await api('PUT', '/settings', { shopName: '   ' }), 422, 'VALIDATION_ERROR');
fail(await api('PUT', '/settings', { shopName: 'x', pin_hash: 'evil' }), 422, 'VALIDATION_ERROR');
assert.equal((db.prepare(`SELECT COUNT(*) n FROM settings WHERE key LIKE 'pin%'`).get() as any).n, 0);
t('shop details: defaults, partial update, validation, secrets not writable');

// ---------- 4-digit app lock ----------
fail(await api('PUT', '/settings/pin', { pin: '12' }), 422, 'VALIDATION_ERROR');
fail(await api('PUT', '/settings/pin', { pin: 'abcd' }), 422, 'VALIDATION_ERROR');
const set1 = ok(await api('PUT', '/settings/pin', { pin: '1234' }));
assert.match(set1.recoveryKey, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
assert.equal(ok(await api('GET', '/settings')).pinEnabled, true);
assert.ok(!JSON.stringify(ok(await api('GET', '/settings'))).includes('1234'));
assert.ok(!(db.prepare(`SELECT value FROM settings WHERE key = 'pin_hash'`).get() as any).value.includes('1234'));          // only a salted hash is stored
ok(await api('POST', '/settings/pin/verify', { pin: '1234' }));
fail(await api('POST', '/settings/pin/verify', { pin: '0000' }), 401, 'UNAUTHORIZED');
fail(await api('PUT', '/settings/pin', { pin: '5678' }), 401, 'UNAUTHORIZED');                                           // changing needs the current PIN
const set2 = ok(await api('PUT', '/settings/pin', { pin: '5678', currentPin: '1234' }));
ok(await api('POST', '/settings/pin/verify', { pin: '5678' }));
fail(await api('POST', '/settings/pin/recover', { recoveryKey: set1.recoveryKey }), 401, 'UNAUTHORIZED');                // the old key died with the old PIN
ok(await api('POST', '/settings/pin/recover', { recoveryKey: set2.recoveryKey.toLowerCase().replaceAll('-', ' ') }));      // forgiving about case and separators
assert.equal(ok(await api('GET', '/settings')).pinEnabled, false);
ok(await api('PUT', '/settings/pin', { pin: '2468' }));
fail(await api('POST', '/settings/pin/disable', { pin: '1111' }), 401, 'UNAUTHORIZED');
ok(await api('POST', '/settings/pin/disable', { pin: '2468' }));
assert.equal(ok(await api('GET', '/settings')).pinEnabled, false);
ok(await api('PUT', '/settings/pin', { pin: '1357' }));
for (let i = 0; i < 4; i++) fail(await api('POST', '/settings/pin/verify', { pin: '0000' }), 401, 'UNAUTHORIZED');
fail(await api('POST', '/settings/pin/verify', { pin: '0000' }), 401, 'UNAUTHORIZED');                                     // 5th miss starts the pause
fail(await api('POST', '/settings/pin/verify', { pin: '1357' }), 429, 'UNAUTHORIZED');                                     // even the right PIN waits
db.prepare(`DELETE FROM settings WHERE key LIKE 'pin\\_%' ESCAPE '\\'`).run();
t('app lock: 4-digit PIN stored hashed, change/disable need the PIN, recovery key, brute-force pause');

// ---------- some real data to protect ----------
const cats = ok(await api('GET', '/inventory/categories')) as Array<{ id: number }>;
ok(await api('POST', '/inventory/items', { name: 'شاشة A12', categoryId: cats[0]!.id, purchasePrice: 10000, sellPrice: 25000, openingQuantity: 3 }), 201);
ok(await api('POST', '/treasury/capital/deposit', { amount: 123456 }), 201);

// ---------- backup ----------
for (const bad of ['123', 'abcd', '12345', 'كلمة-سر-قوية', '']) fail(await api('POST', '/settings/backups', { password: bad }), 422, 'VALIDATION_ERROR');   // the 4-digit rule: too short, letters, too long, long text, empty
const b = ok(await api('POST', '/settings/backups', { password: '4321' }), 201);
assert.match(b.name, /^backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.msbak$/);
// v3 is the gzipped plaintext image, so the copy is SMALLER than the database on disk. That is the change: the old
// assertion said a backup must be at least the size of the database, which described a byte copy of the encrypted file.
assert.ok(b.size < fs.statSync(dbPath).size, `backup ${b.size} bytes must be smaller than the database ${fs.statSync(dbPath).size}`);
assert.equal(ok(await api('GET', '/settings')).backup.lastBackupAt, b.createdAt);
assert.equal(ok(await api('GET', '/settings/backups')).length, 1);
assert.equal(ok(await api('GET', '/dashboard')).lastBackupAt, b.createdAt);
assert.ok(!fs.readdirSync(backupDir).some((n) => n.endsWith('.tmp')));
t('create backup: validation, file written atomically, last-backup recorded, listed, shown on the dashboard');

// the file is useless without the password, and the database inside is still encrypted
const file = path.join(backupDir, b.name);
const raw = fs.readFileSync(file);
assert.ok(!raw.includes(Buffer.from('شاشة A12')) && !raw.includes(key) && !raw.includes(Buffer.from(key.toString('hex'))));
assert.equal(raw.subarray(0, 8).toString(), 'MSBAK001');
t('nothing readable inside the backup (no key, no data)');

// restore into a brand-new location, as if on another PC: only the file + the password
const restored = path.join(tmp, 'other-pc', 'shop.db');
const { key: gotKey, header } = extractBackup(file, '4321', restored);
// v3 carries the image in the clear, so no key travels inside it: the restore path gives the staged copy a key of
// this device's own (core/database/restore.ts, keyStagedImage) and that is what opens it. Same steps here.
assert.equal(header.v, 3); assert.equal(gotKey, null);
const restoredKey = crypto.randomBytes(32);
const sealing = new Database(restored);
try { sealing.pragma(`cipher = 'sqlcipher'`); sealing.pragma(`rekey = "x'${restoredKey.toString('hex')}'"`); } finally { sealing.close(); }
const reopened = openDatabase({ path: restored, key: restoredKey });
assert.equal((reopened.db.prepare('SELECT COUNT(*) n FROM items').get() as any).n, 1);
assert.equal((reopened.db.prepare('SELECT COALESCE(SUM(amount),0) n FROM capital_transactions').get() as any).n, 123456);
reopened.close();
t('the backup restores on another machine with the password alone (data intact)');

// wrong password / damaged file
assert.throws(() => extractBackup(file, 'غلط غلط', path.join(tmp, 'x.db')), /غير صحيحة/);
assert.ok(!fs.existsSync(path.join(tmp, 'x.db')));
const damaged = path.join(tmp, 'damaged.msbak'); const bytes = Buffer.from(raw); bytes[bytes.length - 100] ^= 0xff; fs.writeFileSync(damaged, bytes);
assert.throws(() => extractBackup(damaged, '4321', path.join(tmp, 'y.db')), /تالفة/);
assert.ok(!fs.existsSync(path.join(tmp, 'y.db')) && !fs.existsSync(path.join(tmp, 'y.db.tmp')));
const truncated = path.join(tmp, 'cut.msbak'); fs.writeFileSync(truncated, raw.subarray(0, raw.length - 1000));
assert.throws(() => extractBackup(truncated, '4321', path.join(tmp, 'z.db')), /ناقصة|تالفة/);
fs.writeFileSync(path.join(tmp, 'junk.msbak'), 'not a backup at all');
assert.throws(() => readBackupHeader(path.join(tmp, 'junk.msbak')), /ليس نسخة/);
t('wrong password, flipped byte, truncated file and junk file are all refused (nothing left behind)');

// verify / download / delete through the API
fail(await api('POST', `/settings/backups/${b.name}/verify`, { password: '0000' }), 422, 'VALIDATION_ERROR');
const v = ok(await api('POST', `/settings/backups/${b.name}/verify`, { password: '4321' }));
assert.ok(v.dbBytes > 0);
const dl = await fetch(`${root}/settings/backups/${b.name}/file`);
assert.equal(dl.status, 200); assert.match(dl.headers.get('content-disposition') ?? '', /attachment/);
assert.ok(Buffer.from(await dl.arrayBuffer()).equals(raw));
fail(await api('GET', '/settings/backups/..%2F..%2Fshop.db/file'), 404, 'NOT_FOUND');
fail(await api('DELETE', '/settings/backups/shop.db'), 404, 'NOT_FOUND');
fail(await api('POST', '/settings/backups/backup-2000-01-01T00-00-00.msbak/verify', { password: '1234' }), 404, 'NOT_FOUND');
ok(await api('DELETE', `/settings/backups/${b.name}`));
assert.equal(ok(await api('GET', '/settings/backups')).length, 0); assert.ok(fs.existsSync(dbPath));
t('verify, download (same bytes), delete; path traversal and unknown names refused');

// the live database was not disturbed by backing up
ok(await api('POST', '/inventory/items', { name: 'بعد النسخ', categoryId: cats[0]!.id, purchasePrice: 1, sellPrice: 2 }), 201);
await new Promise((r) => setTimeout(r, 1100));   // backup file names carry the second: two in the same second would be one file
const b2 = ok(await api('POST', '/settings/backups', { password: '8765' }), 201);
assert.notEqual(b2.name, b.name);
t('the app keeps working after a backup; a second backup is a new file');

// no backup option (e.g. tests / unusual mode) → clear error, settings still work
{
  const c2 = buildContainer({ db, capabilities: app0.capabilities });
  const s2 = createApp({ routers: c2.routers, logger: { error: () => {} } }).listen(0);
  const base2 = `http://127.0.0.1:${(s2.address() as AddressInfo).port}/api`;
  const r = await fetch(`${base2}/settings/backups`); const body = await r.json() as any;
  assert.equal(r.status, 503); assert.equal(body.success, false);
  assert.equal(((await (await fetch(`${base2}/settings`)).json()) as any).data.backup.available, false);
  s2.close();
}
t('without a backup configuration the endpoints answer 503 and settings still work');

// ---------- format-level: a backup is deterministic in size and unique per run ----------
const f1 = path.join(tmp, 'f1.msbak'); const f2 = path.join(tmp, 'f2.msbak');
writeBackup({ dbPath, outPath: f1, key, password: 'abcdef' }); writeBackup({ dbPath, outPath: f2, key, password: 'abcdef' });
assert.equal(fs.statSync(f1).size, fs.statSync(f2).size); assert.ok(!fs.readFileSync(f1).equals(fs.readFileSync(f2)));      // fresh salt + iv each time
t('every backup uses a fresh salt and IV');

server.close();
console.log(`\nsettings_smoke: ALL ${passed} GROUPS PASSED`);
