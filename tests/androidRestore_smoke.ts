// Run: npx tsx tests/androidRestore_smoke.ts — restoring an Android (v2) backup on Windows: header, PIN, schema checks, v1.
//
// There is no real phone here: the sample is built exactly as the documented v2 format says (magic + header + SQLCipher file whose
// key is scrypt(NFKC(PIN), salt, 32)), using this repo's own migrations — the same 018 file the Android side applied.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, type Db } from '../backend/src/core/database/connection';
import { FileKeyringStore, KeyManager, SafeStorageKeyProvider, type SafeStorageLike } from '../backend/src/core/database/keyManager';
import { APP_SCHEMA_MAX, loadMigrationFiles, migrate } from '../backend/src/core/database/migrator';
import { applyPendingRestore, hasPendingRestore, stageRestore } from '../backend/src/core/database/restore';
import { CloudBackupService } from '../backend/src/modules/settings/cloudBackup.service';
import { createCloudBackupRouter } from '../backend/src/modules/settings/cloudBackup.routes';
import type { CloudDrive } from '../backend/src/modules/settings/cloudDrive';
import { createApp } from '../backend/src/app';
import { deriveAndroidKey, normalizePin, readBackupHeader, writeBackup, type BackupKdf } from '../backend/src/modules/settings/backupFormat';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '../backend/src/migrations');
const PIN = '0420';
const PIN_SHA_018 = '874374aa6851b407203296a8fa775fa3cfd724a7156acc6c13a513b2278c1a31';
let passed = 0; const t = (s: string) => { passed++; console.log(`  ✓ ${s}`); };
const tmp = (p: string): string => fs.mkdtempSync(path.join(os.tmpdir(), p));
const count = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;

/** A stand-in for Windows DPAPI: every "PC" seals with its own secret. */
const fakeSafeStorage = (secret: string): SafeStorageLike => ({
  isEncryptionAvailable: () => true,
  encryptString: (p) => Buffer.from(`${secret}:${p}`),
  decryptString: (b) => { const s = b.toString(); if (!s.startsWith(`${secret}:`)) throw new Error('wrong user'); return s.slice(secret.length + 1); },
});

/** The migrations up to `upTo`, copied to a temp folder (the migrator applies what it finds there). */
function migrationsUpTo(upTo: number): string {
  const dir = tmp('mig-');
  for (const f of fs.readdirSync(migrationsDir)) {
    const m = /^(\d{3,})_/.exec(f);
    if (m && Number(m[1]) <= upTo) fs.copyFileSync(path.join(migrationsDir, f), path.join(dir, f));
  }
  return dir;
}

/** A "phone" database: encrypted with the PIN-derived key, migrations applied, one row added. */
function phoneDb(a: { key: Buffer; upTo: number; fill?: (db: Db) => void }): { dbPath: string } {
  const dir = tmp('android-');
  const dbPath = path.join(dir, 'shop.db');
  const app = openDatabase({ path: dbPath, key: a.key });
  migrate({ db: app.db, dir: migrationsUpTo(a.upTo), capabilities: app.capabilities });
  a.fill?.(app.db);
  app.db.pragma('wal_checkpoint(TRUNCATE)');                       // the phone copies one complete file
  app.close();
  return { dbPath };
}

/** Writes a v2 .msbak exactly as documented: magic, uint32 BE header length, JSON header, database bytes (no wrap). */
function writeAndroidV2(a: { dbPath: string; outPath: string; salt: Buffer; schemaVersion?: number; now?: Date }): void {
  const bytes = fs.readFileSync(a.dbPath);
  const kdf: BackupKdf = { name: 'scrypt', N: 32768, r: 8, p: 1, salt: a.salt.toString('base64') };
  const header = {
    v: 2, createdAt: (a.now ?? new Date()).toISOString(), kdf, dbBytes: bytes.length,
    dbSha256: crypto.createHash('sha256').update(bytes).digest('hex'), platform: 'android',
    ...(a.schemaVersion === undefined ? {} : { schemaVersion: a.schemaVersion }),
  };
  const hb = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4); len.writeUInt32BE(hb.length);
  fs.writeFileSync(a.outPath, Buffer.concat([Buffer.from('MSBAK001'), len, hb, bytes]));
}

const kdfWith = (salt: Buffer): BackupKdf => ({ name: 'scrypt', N: 32768, r: 8, p: 1, salt: salt.toString('base64') });

/** A "PC": data folder, keyring, encrypted database at the current schema. */
function bootPc(name: string) {
  const dataDir = tmp(`${name}-`);
  const store = new FileKeyringStore(path.join(dataDir, 'config.json'));
  const keys = new KeyManager(store, [new SafeStorageKeyProvider(fakeSafeStorage(name))]);
  const dbPath = path.join(dataDir, 'shop.db');
  const { key } = keys.resolveForDatabase(fs.existsSync(dbPath));
  const app = openDatabase({ path: dbPath, key });
  migrate({ db: app.db, dir: migrationsDir, capabilities: app.capabilities });
  app.close();
  const seal = (k: Buffer) => keys.sealExisting(k);
  const reopenKey = () => new KeyManager(store, [new SafeStorageKeyProvider(fakeSafeStorage(name))]).resolveForDatabase(true).key;
  return { dataDir, store, keys, dbPath, key, seal, reopenKey };
}

// ---------- [1] the phone's file ----------
const salt = crypto.randomBytes(16);
const pinKey = deriveAndroidKey(kdfWith(salt), PIN);
const phone = phoneDb({
  key: pinKey, upTo: 18,
  fill: (db) => { db.prepare("INSERT INTO repair_photos (repair_id, file_name) VALUES (7, 'photo-1.jpg')").run(); },
});
const v2 = path.join(tmp('v2-'), 'android-backup-2026-11-28T20-15-00.msbak');
writeAndroidV2({ dbPath: phone.dbPath, outPath: v2, salt, schemaVersion: 18, now: new Date('2026-11-28T20:15:00Z') });
const read = readBackupHeader(v2);
assert.equal(read.header.v, 2);
assert.equal(read.header.v === 2 && read.header.platform, 'android');
assert.equal(read.header.v === 2 && read.header.schemaVersion, 18);
assert.equal(fs.statSync(v2).size, read.dataOffset + read.header.dbBytes);
assert.equal(loadMigrationFiles(migrationsDir).find((m) => m.version === APP_SCHEMA_MAX)!.checksum, PIN_SHA_018);   // same 018 as the phone
assert.equal(normalizePin('٠٤٢٠'), PIN);                                                                        // Arabic-Indic digits
t('the phone\'s v2 file is read: platform android, schema 18, size matches, and 018 here is byte-identical to the phone\'s');

// ---------- [2] restore it (PIN typed in Arabic-Indic digits) ----------
const pc1 = bootPc('pc1');
stageRestore({ dataDir: pc1.dataDir, backupFile: v2, password: '٠٤٢٠', sourceName: path.basename(v2), sealKey: pc1.seal, migrationsDir });
assert.equal(hasPendingRestore(pc1.dataDir), true);
const applied = applyPendingRestore({ dataDir: pc1.dataDir, store: pc1.store });
assert.equal(applied.applied, true, JSON.stringify(applied));
const key1 = pc1.reopenKey();
assert.ok(key1.equals(pinKey), 'the phone backup key became this PC\'s key');
const db1 = openDatabase({ path: pc1.dbPath, key: key1 });
const qc = db1.db.pragma('quick_check') as Array<Record<string, string>>;
assert.ok(qc.every((r) => Object.values(r)[0] === 'ok'));
assert.equal(count(db1.db, 'SELECT MAX(version) AS n FROM schema_migrations'), 18);
assert.equal(count(db1.db, "SELECT COUNT(*) AS n FROM repair_photos WHERE file_name = 'photo-1.jpg'"), 1);
const again = migrate({ db: db1.db, dir: migrationsDir, capabilities: db1.capabilities });
assert.deepEqual(again.applied, []); assert.equal(again.currentVersion, 18);
db1.close();
t('restore: staged, swapped at the next start, opens at 18 with the phone rows, quick_check ok, nothing left to migrate');

// ---------- [3] wrong PIN ----------
const pc2 = bootPc('pc2');
assert.throws(() => stageRestore({ dataDir: pc2.dataDir, backupFile: v2, password: '9999', sourceName: 'x', sealKey: pc2.seal, migrationsDir }),
  /الرقم السري غلط أو الملف تالف/);
assert.equal(hasPendingRestore(pc2.dataDir), false);
assert.ok(!fs.existsSync(path.join(pc2.dataDir, 'restore')));
t('wrong PIN: a clear message ("wrong PIN or damaged file"), nothing staged, live data untouched');

// ---------- [4] an older phone backup (17) upgrades cleanly ----------
const salt17 = crypto.randomBytes(16);
const phone17 = phoneDb({
  key: deriveAndroidKey(kdfWith(salt17), PIN), upTo: 17,
  fill: (db) => { db.prepare("INSERT INTO customers (name) VALUES ('عميل من الموبايل')").run(); },
});
const v17 = path.join(tmp('v17-'), 'android-backup-2026-11-20T10-00-00.msbak');
writeAndroidV2({ dbPath: phone17.dbPath, outPath: v17, salt: salt17, schemaVersion: 17, now: new Date('2026-11-20T10:00:00Z') });
const pc3 = bootPc('pc3');
stageRestore({ dataDir: pc3.dataDir, backupFile: v17, password: PIN, sourceName: path.basename(v17), sealKey: pc3.seal, migrationsDir });
assert.equal(applyPendingRestore({ dataDir: pc3.dataDir, store: pc3.store }).applied, true);
const db3 = openDatabase({ path: pc3.dbPath, key: pc3.reopenKey() });
const up = migrate({ db: db3.db, dir: migrationsDir, capabilities: db3.capabilities });
assert.deepEqual(up.applied, ['018_repair_photos.sql']); assert.equal(up.currentVersion, 18);
assert.equal(count(db3.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل من الموبايل'"), 1);
assert.equal(count(db3.db, 'SELECT COUNT(*) AS n FROM repair_photos'), 0);
db3.close();
t('a schema 17 phone backup restores and upgrades to 18 at the next start (018 applied, phone rows kept)');

// ---------- [5] a newer phone backup is refused ----------
const salt19 = crypto.randomBytes(16);
const phone19 = phoneDb({
  key: deriveAndroidKey(kdfWith(salt19), PIN), upTo: 18,
  fill: (db) => { db.prepare("INSERT INTO schema_migrations (version, name, checksum) VALUES (19, 'future', 'x')").run(); },
});
const v19 = path.join(tmp('v19-'), 'android-backup-2026-11-29T08-00-00.msbak');
writeAndroidV2({ dbPath: phone19.dbPath, outPath: v19, salt: salt19, schemaVersion: 19 });
const pc4 = bootPc('pc4');
assert.throws(() => stageRestore({ dataDir: pc4.dataDir, backupFile: v19, password: PIN, sourceName: 'x', sealKey: pc4.seal, migrationsDir }),
  /أحدث من البرنامج/);
assert.equal(hasPendingRestore(pc4.dataDir), false);
t('a backup above APP_SCHEMA_MAX (19) is refused: "newer than the program", nothing staged');

// ---------- [6] a backup whose 018 does not match this program is refused ----------
const saltBad = crypto.randomBytes(16);
const phoneBad = phoneDb({
  key: deriveAndroidKey(kdfWith(saltBad), PIN), upTo: 18,
  fill: (db) => { db.prepare("UPDATE schema_migrations SET checksum = 'deadbeef' WHERE version = 18").run(); },
});
const vBad = path.join(tmp('vbad-'), 'android-backup-2026-11-29T09-00-00.msbak');
writeAndroidV2({ dbPath: phoneBad.dbPath, outPath: vBad, salt: saltBad, schemaVersion: 18 });
const pc5 = bootPc('pc5');
assert.throws(() => stageRestore({ dataDir: pc5.dataDir, backupFile: vBad, password: PIN, sourceName: 'x', sealKey: pc5.seal, migrationsDir }),
  /مش متوافقة مع البرنامج/);
assert.equal(hasPendingRestore(pc5.dataDir), false);
t('a backup built on a different 018 (checksum differs) is refused before anything is written');

// ---------- [7] a damaged file ----------
const whole = fs.readFileSync(v2);
const cut = path.join(tmp('cut-'), 'android-backup-2026-11-28T20-15-00.msbak');
fs.writeFileSync(cut, whole.subarray(0, whole.length - 100));
assert.throws(() => stageRestore({ dataDir: pc5.dataDir, backupFile: cut, password: PIN, sourceName: 'x', sealKey: pc5.seal, migrationsDir }), /تالف/);
const flipped = Buffer.from(whole); flipped[flipped.length - 5000] = flipped[flipped.length - 5000]! ^ 0xff;
const bad = path.join(tmp('flip-'), 'android-backup-2026-11-28T20-15-00.msbak');
fs.writeFileSync(bad, flipped);
assert.throws(() => stageRestore({ dataDir: pc5.dataDir, backupFile: bad, password: PIN, sourceName: 'x', sealKey: pc5.seal, migrationsDir }), /تالف/);
assert.equal(hasPendingRestore(pc5.dataDir), false);
t('a truncated or bit-flipped file is refused as damaged (size and sha256 are checked before the database is opened)');

// ---------- [8] the Windows v1 path is unchanged ----------
const pcA = bootPc('pcA');
const a = openDatabase({ path: pcA.dbPath, key: pcA.key });
a.db.prepare("INSERT INTO customers (name) VALUES ('عميل ويندوز')").run();
a.db.pragma('wal_checkpoint(TRUNCATE)');
const v1 = path.join(tmp('v1-'), 'backup-2026-11-25T09-00-00.msbak');
writeBackup({ dbPath: pcA.dbPath, outPath: v1, key: pcA.key, password: '1234', now: new Date('2026-11-25T09:00:00Z') });
a.close();
const pcB = bootPc('pcB');
stageRestore({ dataDir: pcB.dataDir, backupFile: v1, password: '1234', sourceName: path.basename(v1), sealKey: pcB.seal, migrationsDir });
assert.equal(applyPendingRestore({ dataDir: pcB.dataDir, store: pcB.store }).applied, true);
const dbB = openDatabase({ path: pcB.dbPath, key: pcB.reopenKey() });
assert.equal(count(dbB.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل ويندوز'"), 1);
assert.equal(count(dbB.db, 'SELECT MAX(version) AS n FROM schema_migrations'), 18);
dbB.close();
t('a Windows v1 backup still restores with its 4-digit password (the old path is untouched)');

// ---------- [9] the Drive list + restore route (fake Drive, real service and router) ----------
const pc6 = bootPc('pc6');
const driveFiles = new Map<string, { name: string; props: Record<string, string>; data: Buffer }>();
const fakeDrive: CloudDrive = {
  authorize: async () => 'R',
  upload: async () => undefined,
  list: async () => [...driveFiles].map(([id, f]) => ({ id, name: f.name, createdTime: '2026-11-28T20:15:00.000Z', size: f.data.length, appProperties: f.props })),
  remove: async () => undefined,
  revoke: async () => undefined,
  download: async (_r, id, dest, range) => {
    const f = driveFiles.get(id)!;
    const bytes = range ? f.data.subarray(range.start, Math.min(range.end + 1, f.data.length)) : f.data;
    fs.writeFileSync(dest, bytes);
  },
};
driveFiles.set('android-1', { name: path.basename(v2), props: { platform: 'android', format: 'msbak-v2' }, data: fs.readFileSync(v2) });
driveFiles.set('android-2', { name: 'android-backup-2026-11-29T07-00-00.msbak', props: { platform: 'android', format: 'msbak-v2' }, data: fs.readFileSync(v19) });
driveFiles.set('pc-1', { name: 'pc-backup-2026-11-28T20-00-00.msbak', props: { app: 'fixmanager', platform: 'pc', format: 'msbak-v1' }, data: Buffer.from('x') });
const stateFile = path.join(pc6.dataDir, 'cloud-backup.json');
fs.writeFileSync(stateFile, JSON.stringify({ refreshTokenEnc: 's:REFRESH', passwordEnc: 's:0420' }));
const seal = { available: () => true, enc: (p: string) => `s:${p}`, dec: (x: string) => x.slice(2) };
let restarts = 0;
const live = openDatabase({ path: path.join(pc6.dataDir, 'live.db'), key: crypto.randomBytes(32) });
const svc = new CloudBackupService(live.db, {
  dbPath: pc6.dbPath, key: pc6.key, stateFile, seal, drive: fakeDrive,
  sealKey: pc6.seal, onRestoreStaged: () => { restarts++; }, migrationsDir, log: () => {},
});
const listed = await svc.listAndroid();
assert.deepEqual(listed.map((b) => b.id).sort(), ['android-1', 'android-2']);          // the PC backup is not in this list
assert.equal(listed.find((b) => b.id === 'android-1')!.schemaVersion, 18);             // read from the header, not downloaded whole
assert.equal(listed.find((b) => b.id === 'android-2')!.schemaVersion, 19);
assert.equal(listed.filter((b) => b.newest).length, 1);                                  // exactly one row is flagged newest
assert.equal(listed[0]!.newest, true);                                                   // and it is the first row
const server = createApp({ routers: { '/settings/cloud-backup': createCloudBackupRouter(svc) }, logger: { error: () => {} } }).listen(0);
const root = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
const post = async (url: string, body: unknown) => {
  const r = await fetch(root + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as { data?: unknown; error?: { message: string } } };
};
assert.equal((await post('/settings/cloud-backup/android/android-1/restore', { pin: '12' })).status, 422);
let r = await post('/settings/cloud-backup/android/nope/restore', { pin: PIN });
assert.equal(r.status, 404);
assert.equal(hasPendingRestore(pc6.dataDir), false);
r = await post('/settings/cloud-backup/android/android-1/restore', { pin: '٠٤٢٠' });
assert.equal(r.status, 200, JSON.stringify(r.body));
await new Promise((res) => setTimeout(res, 100));
assert.equal(hasPendingRestore(pc6.dataDir), true);
assert.equal(restarts, 1);                                                              // the restart is asked for after the answer
server.close(); live.close();
t('Drive list + restore route: only android files listed with their header version, bad/unknown refused, staging + restart');

console.log(`\nandroidRestore_smoke: ALL ${passed} GROUPS PASSED`);
