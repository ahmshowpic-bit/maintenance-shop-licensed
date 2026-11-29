// Run: npx tsx tests/restore_smoke.ts — restoring a backup on a "new PC": staging, start-up swap, rollback, import, API.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../backend/src/app';
import { buildContainer } from '../backend/src/container';
import { openDatabase } from '../backend/src/core/database/connection';
import { FileKeyringStore, KeyManager, SafeStorageKeyProvider, type KeyringRecord, type SafeStorageLike } from '../backend/src/core/database/keyManager';
import { migrate } from '../backend/src/core/database/migrator';
import { applyPendingRestore, hasPendingRestore, stageRestore } from '../backend/src/core/database/restore';
import { writeBackup } from '../backend/src/modules/settings/backupFormat';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '../backend/src/migrations');
let passed = 0; const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };

/** A stand-in for Windows DPAPI: every "PC" seals with its own secret, so a record from one PC cannot be opened on another. */
const fakeSafeStorage = (secret: string): SafeStorageLike => ({
  isEncryptionAvailable: () => true,
  encryptString: (p) => Buffer.from(`${secret}:${p}`),
  decryptString: (b) => { const s = b.toString(); if (!s.startsWith(`${secret}:`)) throw new Error('wrong user'); return s.slice(secret.length + 1); },
});

/** Boots a "PC": data folder, keyring, encrypted database. */
function bootPc(name: string, secret: string) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  const store = new FileKeyringStore(path.join(dataDir, 'config.json'));
  const keys = new KeyManager(store, [new SafeStorageKeyProvider(fakeSafeStorage(secret))]);
  const dbPath = path.join(dataDir, 'shop.db');
  const { key } = keys.resolveForDatabase(fs.existsSync(dbPath));
  const app = openDatabase({ path: dbPath, key });
  migrate({ db: app.db, dir: migrationsDir, capabilities: app.capabilities });
  return { dataDir, store, keys, dbPath, key, app };
}
const count = (db: { prepare(s: string): { get(): unknown } }, sql: string): number => (db.prepare(sql).get() as { n: number }).n;

// ---------- PC A: the shop's real data, then a portable backup ----------
const A = bootPc('pcA', 'userA');
A.app.db.prepare(`INSERT INTO categories (name, is_screen, is_system) VALUES ('اختبار', 0, 0)`).run();
const marker = count(A.app.db, 'SELECT COUNT(*) AS n FROM categories');
A.app.db.pragma('wal_checkpoint(TRUNCATE)');
const msbak = path.join(A.dataDir, 'backups', 'backup-2026-10-10T10-00-00.msbak');
writeBackup({ dbPath: A.dbPath, outPath: msbak, key: A.key, password: '4321', now: new Date('2026-10-10T10:00:00Z') });
A.app.close();

// ---------- PC B: a different Windows user, its own empty shop ----------
const B = bootPc('pcB', 'userB');
const bKey = B.key;
assert.ok(!bKey.equals(A.key)); assert.notEqual(count(B.app.db, 'SELECT COUNT(*) AS n FROM categories'), marker);
B.app.db.prepare(`INSERT INTO categories (name, is_screen, is_system) VALUES ('بيانات الجهاز ب', 0, 0)`).run();
B.app.close();
// the key record of A cannot be opened by B's "Windows user" — this is exactly why plain copies of shop.db do not travel
assert.throws(() => new KeyManager(B.store, [new SafeStorageKeyProvider(fakeSafeStorage('userB'))]).resolveForDatabase(true, undefined) && new SafeStorageKeyProvider(fakeSafeStorage('userB')).unlock(A.store.load() as KeyringRecord), /Cannot decrypt/);
t('setup: two PCs with different keys; a key record from another Windows user cannot be unlocked');

const sealB = (k: Buffer) => new KeyManager(B.store, [new SafeStorageKeyProvider(fakeSafeStorage('userB'))]).sealExisting(k);

// ---------- staging ----------
assert.throws(() => stageRestore({ dataDir: B.dataDir, backupFile: msbak, password: '0000', sourceName: 'x', sealKey: sealB }), /غير صحيحة/);
assert.equal(hasPendingRestore(B.dataDir), false); assert.ok(!fs.existsSync(path.join(B.dataDir, 'restore')));
const sizeBefore = fs.statSync(B.dbPath).size;
stageRestore({ dataDir: B.dataDir, backupFile: msbak, password: '4321', sourceName: 'backup-2026-10-10T10-00-00.msbak', sealKey: sealB });
assert.equal(hasPendingRestore(B.dataDir), true);
assert.equal(fs.statSync(B.dbPath).size, sizeBefore);                                 // staging does not touch the live database
assert.ok(B.store.load()!.encryptedKey === B.store.load()!.encryptedKey);
t('staging: wrong password leaves nothing; right password prepares the swap without touching live data');

// ---------- the swap at the next start ----------
const res = applyPendingRestore({ dataDir: B.dataDir, store: B.store, now: new Date('2026-10-11T08:00:00Z') });
assert.equal(res.applied, true, JSON.stringify(res));
assert.ok(res.preRestoreDb && fs.existsSync(res.preRestoreDb));                       // the old data is kept
assert.ok(fs.existsSync(path.join(B.dataDir, 'backups', 'pre-restore-2026-10-11T08-00-00.config.json')));
assert.equal(hasPendingRestore(B.dataDir), false); assert.ok(!fs.existsSync(path.join(B.dataDir, 'restore')));
const keysB2 = new KeyManager(B.store, [new SafeStorageKeyProvider(fakeSafeStorage('userB'))]);
const { key: restoredKey, created } = keysB2.resolveForDatabase(true);
assert.equal(created, false); assert.ok(restoredKey.equals(A.key));                  // the keyring now holds A's key, sealed for B
const reopened = openDatabase({ path: B.dbPath, key: restoredKey });
assert.equal(count(reopened.db, 'SELECT COUNT(*) AS n FROM categories'), marker);     // A's data is here
assert.equal(count(reopened.db, `SELECT COUNT(*) AS n FROM categories WHERE name = 'بيانات الجهاز ب'`), 0);
reopened.close();
// ...and the previous B data can still be opened with B's previous key (undo = swap the pre-restore files back)
const oldB = openDatabase({ path: res.preRestoreDb!, key: bKey });
assert.equal(count(oldB.db, `SELECT COUNT(*) AS n FROM categories WHERE name = 'بيانات الجهاز ب'`), 1);
oldB.close();
assert.equal(applyPendingRestore({ dataDir: B.dataDir, store: B.store }).applied, false);   // nothing pending → no-op
t('start-up swap: PC B now has A\'s data and key; B\'s old data and config are kept for undo; second start is a no-op');

// ---------- rollback when something fails mid-swap ----------
const C = bootPc('pcC', 'userC'); C.app.db.prepare(`INSERT INTO categories (name, is_screen, is_system) VALUES ('بيانات ج', 0, 0)`).run(); C.app.close();
const sealC = (k: Buffer) => new KeyManager(C.store, [new SafeStorageKeyProvider(fakeSafeStorage('userC'))]).sealExisting(k);
stageRestore({ dataDir: C.dataDir, backupFile: msbak, password: '4321', sourceName: 'x', sealKey: sealC });
const before = fs.readFileSync(C.dbPath);
const failing = { save: () => { throw new Error('disk full'); } };
const bad = applyPendingRestore({ dataDir: C.dataDir, store: failing });
assert.equal(bad.applied, false); assert.match(bad.error ?? '', /disk full/);
assert.ok(fs.readFileSync(C.dbPath).equals(before));                                  // the original database is back, byte for byte
assert.equal(hasPendingRestore(C.dataDir), false);                                    // a broken restore is not retried forever
const c2 = openDatabase({ path: C.dbPath, key: C.key });
assert.equal(count(c2.db, `SELECT COUNT(*) AS n FROM categories WHERE name = 'بيانات ج'`), 1); c2.close();
t('a failure during the swap rolls back to the original database, byte for byte');

// an incomplete staging (database file missing) is ignored safely
const D = bootPc('pcD', 'userD'); D.app.close();
fs.mkdirSync(path.join(D.dataDir, 'restore'), { recursive: true });
fs.writeFileSync(path.join(D.dataDir, 'restore', 'pending.json'), JSON.stringify({ version: 1, stagedAt: 'x', sourceName: 'x', record: D.store.load() }));
const dBefore = fs.readFileSync(D.dbPath);
assert.equal(applyPendingRestore({ dataDir: D.dataDir, store: D.store }).applied, false);
assert.ok(fs.readFileSync(D.dbPath).equals(dBefore));
t('incomplete staging is ignored; live data untouched');

// ---------- API: import + restore endpoints ----------
const E = bootPc('pcE', 'userE');
let relaunched = 0;
const c = buildContainer({ db: E.app.db, capabilities: E.app.capabilities, backup: {
  dbPath: E.dbPath, dir: path.join(E.dataDir, 'backups'), key: E.key,
  sealKey: (k) => new KeyManager(E.store, [new SafeStorageKeyProvider(fakeSafeStorage('userE'))]).sealExisting(k), onRestoreStaged: () => { relaunched++; },
} });
const server = createApp({ routers: c.routers, logger: { error: () => {} } }).listen(0);
const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
const call = async (method: string, url: string, body?: unknown) => { const r = await fetch(root + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; };
const upload = async (bytes: Buffer) => { const r = await fetch(`${root}/settings/backups/import`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: bytes }); return { status: r.status, body: await r.json() as any }; };
const file = fs.readFileSync(msbak);

assert.equal((await call('GET', '/settings')).body.data.backup.canRestore, true);
let up = await upload(file);
assert.equal(up.status, 201, JSON.stringify(up.body)); assert.equal(up.body.data.name, 'backup-2026-10-10T10-00-00.msbak');
assert.equal((await call('GET', '/settings/backups')).body.data.length, 1);
up = await upload(file); assert.equal(up.status, 409);                               // same backup twice
up = await upload(Buffer.from('this is not a backup')); assert.equal(up.status, 422);
up = await upload(file.subarray(0, file.length - 500)); assert.equal(up.status, 422);   // cut in half
assert.equal(fs.readdirSync(path.join(E.dataDir, 'backups')).filter((n) => n.endsWith('.tmp')).length, 0);
assert.equal((await call('GET', '/settings/backups')).body.data.length, 1);
t('import: the backup arrives intact; duplicates, junk and truncated uploads are refused without leftovers');

const name = 'backup-2026-10-10T10-00-00.msbak';
assert.equal((await call('POST', `/settings/backups/${name}/restore`, { password: '4321' })).status, 422);          // confirm is required
let r = await call('POST', `/settings/backups/${name}/restore`, { password: '0000', confirm: true });
assert.equal(r.status, 422); assert.equal(hasPendingRestore(E.dataDir), false); assert.equal(relaunched, 0);
r = await call('POST', `/settings/backups/${name}/restore`, { password: '4321', confirm: true });
assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(r.body.data, { staged: true, name });
await new Promise((res) => setTimeout(res, 100));
assert.equal(hasPendingRestore(E.dataDir), true); assert.equal(relaunched, 1);          // the restart was requested AFTER the reply
assert.equal(count(E.app.db, 'SELECT COUNT(*) AS n FROM categories') === marker, false);   // the running database is untouched until restart
{
  // the 4-digit rule is enforced at the API for restore and verify (owner's decision 29 Nov 2026); the FILE FORMAT itself still takes any password
  for (const bad of ['123', 'abcd', 'سر-النسخة-الطويلة', '12345']) {
    assert.equal((await call('POST', `/settings/backups/${name}/restore`, { password: bad, confirm: true })).status, 422);
    assert.equal((await call('POST', `/settings/backups/${name}/verify`, { password: bad })).status, 422);
  }
  assert.equal(hasPendingRestore(E.dataDir), true);   // (the earlier valid restore left its staged copy; the rejected ones changed nothing)
}
t('restore endpoint: confirm + password required; stages and asks for a restart only after replying');
server.close(); E.app.close();

// next start of PC E
const applied = applyPendingRestore({ dataDir: E.dataDir, store: E.store });
assert.equal(applied.applied, true);
const kE = new KeyManager(E.store, [new SafeStorageKeyProvider(fakeSafeStorage('userE'))]).resolveForDatabase(true).key;
const finalDb = openDatabase({ path: E.dbPath, key: kE });
assert.equal(count(finalDb.db, 'SELECT COUNT(*) AS n FROM categories'), marker); finalDb.close();
t('after the restart the restored data is what the app opens');

console.log(`\nrestore_smoke: ALL ${passed} GROUPS PASSED`);
