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
/**
 * Nothing about the schema is pinned here, on purpose. This suite used to hold the newest migration's checksum and the number
 * 53 as constants; 054..059 shipped and the pins stayed, so the assertions below quietly stopped covering the newest
 * migration and the Android-restore path ran unguarded for four releases without a single red. The ceiling and the checksums
 * are now read from the files this build actually ships, so they cannot go stale. The other half of that guard — a shipped
 * migration is frozen and may never be edited — lives where it belongs, in tests/migrations_frozen_smoke.ts and
 * backend/src/migrations/checksums.json.
 */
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
// The ceiling is what this build ships, not a number written down here: the newest file is APP_SCHEMA_MAX, and the set is
// ordered and free of duplicates (a renumbered or duplicated migration is what actually breaks a restore).
const shipped = loadMigrationFiles(migrationsDir);
const ceiling = shipped[shipped.length - 1]!;
assert.equal(ceiling.version, APP_SCHEMA_MAX, `the newest shipped migration is ${ceiling.version}, and APP_SCHEMA_MAX must say so`);
assert.ok(shipped.length >= 18, 'this build ships at least the 18 the phone sample is built on');
assert.equal(new Set(shipped.map((m) => m.version)).size, shipped.length, 'no two migrations claim the same version');
for (let i = 1; i < shipped.length; i++) assert.ok(shipped[i]!.version > shipped[i - 1]!.version, 'the shipped set is in order');
// The phone's file carries, in its own schema_migrations, exactly the checksums this build ships — that is the comparison the
// restore path makes before it stages anything, so this is a real phone sample and not one this program would refuse.
const phoneCheck = openDatabase({ path: phone.dbPath, key: pinKey, readonly: true });
const recorded = phoneCheck.db.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version').all() as Array<{ version: number; name: string; checksum: string }>;
phoneCheck.close();
assert.equal(recorded[recorded.length - 1]!.version, 18, 'the phone sample is at 018');
assert.equal(recorded.length, shipped.filter((m) => m.version <= 18).length, 'it carries every migration this build ships up to 018');
for (const r of recorded) {
  const mine = shipped.find((m) => m.version === r.version);
  assert.ok(mine, `migration ${r.version} on the phone is one this build ships`);
  assert.equal(r.checksum, mine.checksum, `migration ${r.version} is byte-identical on the phone and in this build`);
}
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
// the file is from the previous release: this build upgrades it at start-up, keeping its rows
const rowsBefore = count(db1.db, 'SELECT COUNT(*) AS n FROM schema_migrations');
const upgrade = migrate({ db: db1.db, dir: migrationsDir, capabilities: db1.capabilities });
assert.ok(upgrade.applied.length > 0, JSON.stringify(upgrade.applied));
assert.equal(upgrade.currentVersion, APP_SCHEMA_MAX);
assert.equal(count(db1.db, "SELECT COUNT(*) AS n FROM repair_photos WHERE file_name = 'photo-1.jpg'"), 1);
const qc2 = db1.db.pragma('quick_check') as Array<Record<string, string>>;
assert.ok(qc2.every((r) => Object.values(r)[0] === 'ok'));
assert.equal(count(db1.db, 'SELECT COUNT(*) AS n FROM schema_migrations'), rowsBefore + upgrade.applied.length);
const again = migrate({ db: db1.db, dir: migrationsDir, capabilities: db1.capabilities });
assert.deepEqual(again.applied, []); assert.equal(again.currentVersion, APP_SCHEMA_MAX);
db1.close();
t('restore: staged, swapped at the next start, opens at 18 with the phone rows, then upgrades to ' + APP_SCHEMA_MAX + ' keeping them, nothing left to migrate');

// ---------- [3] wrong PIN ----------
const pc2 = bootPc('pc2');
assert.throws(() => stageRestore({ dataDir: pc2.dataDir, backupFile: v2, password: '9999', sourceName: 'x', sealKey: pc2.seal, migrationsDir }),
  /الرمز السري غير صحيح أو الملف تالف/);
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
const expectedUpgrade = fs.readdirSync(migrationsDir).filter((f) => Number(/^(\d{3,})_/.exec(f)?.[1] ?? 0) > 17).sort();
assert.deepEqual(up.applied, expectedUpgrade); assert.equal(up.currentVersion, APP_SCHEMA_MAX);
assert.equal(count(db3.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل من الموبايل'"), 1);
assert.equal(count(db3.db, 'SELECT COUNT(*) AS n FROM repair_photos'), 0);
db3.close();
t('a schema 17 phone backup restores and upgrades to the current schema at the next start (phone rows kept)');

// ---------- [5] a newer phone backup is refused ----------
const salt19 = crypto.randomBytes(16);
const phone19 = phoneDb({
  key: deriveAndroidKey(kdfWith(salt19), PIN), upTo: 18,
  fill: (db) => { db.prepare('INSERT INTO schema_migrations (version, name, checksum) VALUES (?, ?, ?)').run(APP_SCHEMA_MAX + 1, 'future', 'x'); },
});
const v19 = path.join(tmp('v19-'), 'android-backup-2026-11-29T08-00-00.msbak');
writeAndroidV2({ dbPath: phone19.dbPath, outPath: v19, salt: salt19, schemaVersion: APP_SCHEMA_MAX + 1 });
const pc4 = bootPc('pc4');
assert.throws(() => stageRestore({ dataDir: pc4.dataDir, backupFile: v19, password: PIN, sourceName: 'x', sealKey: pc4.seal, migrationsDir }),
  /أحدث من البرنامج/);
assert.equal(hasPendingRestore(pc4.dataDir), false);
t('a backup above APP_SCHEMA_MAX is refused: "newer than the program", nothing staged');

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
  /غير متوافقة مع إصدار البرنامج الحالي/);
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
assert.equal(count(dbB.db, 'SELECT MAX(version) AS n FROM schema_migrations'), APP_SCHEMA_MAX);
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
assert.equal(listed.find((b) => b.id === 'android-2')!.schemaVersion, APP_SCHEMA_MAX + 1);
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


// ---------- [10] Windows backups on Drive: two lists, restore by kind, retention and verify-before-delete ----------
const pc7 = bootPc('pc7');
const v1b = path.join(tmp('v1b-'), 'pc-backup-2026-11-29T09-00-00.msbak');
writeBackup({ dbPath: pcA.dbPath, outPath: v1b, key: pcA.key, password: '1234', now: new Date('2026-11-29T09:00:00Z') });
const pcFiles7 = new Map<string, { name: string; props: Record<string, string>; data: Buffer; created: string; sizeLie?: number }>();
const PCP = { app: 'fixmanager', platform: 'pc', format: 'msbak-v1' };
pcFiles7.set('pc-old', { name: 'pc-backup-2026-11-25T09-00-00.msbak', props: PCP, data: fs.readFileSync(v1), created: '2026-11-25T09:00:00.000Z' });
pcFiles7.set('pc-new', { name: 'pc-backup-2026-11-29T09-00-00.msbak', props: PCP, data: fs.readFileSync(v1b), created: '2026-11-29T09:00:00.000Z' });
pcFiles7.set('and-1', { name: path.basename(v2), props: { platform: 'android', format: 'msbak-v2' }, data: fs.readFileSync(v2), created: '2026-11-28T20:15:00.000Z' });
pcFiles7.set('other', { name: 'notes.txt', props: {}, data: Buffer.from('x'), created: '2026-01-01T00:00:00.000Z' });
const removed: string[] = []; let lieOnUpload = 0; let upN = 0; let hdrCorrupt = false;
const drive7: CloudDrive = {
  authorize: async () => 'R',
  upload: async (_r, name, filePath, props) => {
    upN++; const data = fs.readFileSync(filePath);
    pcFiles7.set('up' + upN, { name, props, data: hdrCorrupt ? Buffer.concat([data.subarray(0, 20), Buffer.alloc(data.length - 20)]) : data, created: new Date(clock7).toISOString(), ...(lieOnUpload ? { sizeLie: data.length - lieOnUpload } : {}) });
  },
  list: async () => [...pcFiles7].map(([id, f]) => ({ id, name: f.name, createdTime: f.created, size: f.sizeLie ?? f.data.length, appProperties: f.props })),
  remove: async (_r, id) => { removed.push(id); pcFiles7.delete(id); },
  revoke: async () => undefined,
  download: async (_r, id, dest, range) => { const f = pcFiles7.get(id)!; fs.writeFileSync(dest, range ? f.data.subarray(range.start, Math.min(range.end + 1, f.data.length)) : f.data); },
};
let clock7 = new Date('2026-11-29T21:00:00Z').getTime();
const stateFile7 = path.join(pc7.dataDir, 'cloud-backup.json');
fs.writeFileSync(stateFile7, JSON.stringify({ refreshTokenEnc: 's:REFRESH', passwordEnc: 's:1234' }));
const live7 = openDatabase({ path: pc7.dbPath, key: pc7.key }); migrate({ db: live7.db, dir: migrationsDir, capabilities: live7.capabilities });
let restarts7 = 0;
const svc7 = new CloudBackupService(live7.db, { dbPath: pc7.dbPath, key: pc7.key, stateFile: stateFile7, seal, drive: drive7, sealKey: pc7.seal, onRestoreStaged: () => { restarts7++; }, migrationsDir, log: () => {}, now: () => new Date(clock7) });
const l7 = await svc7.listDrive();
assert.deepEqual(l7.windows.map((b) => b.id), ['pc-new', 'pc-old']); assert.equal(l7.windows[0]!.newest, true); assert.equal(l7.windows[1]!.newest, false);
assert.deepEqual(l7.android.map((b) => b.id), ['and-1']); assert.equal(l7.windowsCount, 2); assert.equal(l7.androidCount, 1);
assert.ok(l7.windows[0]!.bytes > 0);
t('listDrive: two lists, newest first, newest flagged, counts, other files ignored');
const server7 = createApp({ routers: { '/settings/cloud-backup': createCloudBackupRouter(svc7) }, logger: { error: () => {} } }).listen(0);
const root7 = `http://127.0.0.1:${(server7.address() as { port: number }).port}/api`;
const post7 = async (url: string, body: unknown) => { const r = await fetch(root7 + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as { error?: { message: string } } }; };
const get7 = await fetch(root7 + '/settings/cloud-backup/backups'); assert.equal(get7.status, 200);
assert.equal(((await get7.json()) as { data: { windowsCount: number } }).data.windowsCount, 2);
assert.equal((await post7('/settings/cloud-backup/windows/and-1/restore', { pin: PIN })).status, 404);      // an Android file on the Windows path
assert.equal((await post7('/settings/cloud-backup/android/pc-new/restore', { pin: '1234' })).status, 404);  // a Windows file on the Android path
assert.equal((await post7('/settings/cloud-backup/windows/other/restore', { pin: '1234' })).status, 404);
assert.equal(hasPendingRestore(pc7.dataDir), false);
const wrong = await post7('/settings/cloud-backup/windows/pc-new/restore', { pin: '9999' });
assert.ok(wrong.status >= 400 && wrong.status < 500); assert.equal(hasPendingRestore(pc7.dataDir), false);
const okR = await post7('/settings/cloud-backup/windows/pc-new/restore', { pin: '١٢٣٤' });
assert.equal(okR.status, 200, JSON.stringify(okR.body)); await new Promise((res) => setTimeout(res, 100));
assert.equal(hasPendingRestore(pc7.dataDir), true); assert.equal(restarts7, 1); assert.equal(removed.length, 0);
t('Windows restore: right PIN (Arabic digits too) stages + restarts; wrong PIN refused; Android/other ids refused on each path; nothing deleted');
server7.close();

// retention + verification: a change in the data makes the next manual backup upload
const bump = (): void => { live7.db.prepare("INSERT INTO customers (name) VALUES (?)").run('c' + Math.random()); clock7 += 3600_000; };
bump(); await svc7.runNow(true, true);
assert.deepEqual([...removed].sort(), ['pc-new', 'pc-old']);                                      // verified upload -> only the newest Windows copy is kept
assert.ok(pcFiles7.has('and-1') && pcFiles7.has('other'));
assert.equal(svc7.status().count, 1); assert.equal(svc7.status().androidCount, 1);
t('after a verified upload only the newest Windows file is kept; Android and other files stay');
bump(); lieOnUpload = 1;
await assert.rejects(svc7.runNow(true, true), (e: { code?: string }) => e.code === 'verify_size');
assert.equal(removed.length, 2); assert.equal([...pcFiles7.keys()].filter((k) => k.startsWith('up')).length, 2);
const st = JSON.parse(fs.readFileSync(stateFile7, 'utf8')) as { badIds?: string[] }; assert.deepEqual(st.badIds, ['up2']);
lieOnUpload = 0;
const l8 = await svc7.listDrive(); assert.ok(!l8.windows.some((b) => b.id === 'up2')); assert.equal(l8.windowsCount, 1);
assert.equal((await post7('/settings/cloud-backup/windows/up2/restore', { pin: '1234' }).catch(() => ({ status: 404 }))).status, 404);
t('size mismatch after upload: error, NOTHING deleted, bad file recorded and never listed/counted');
bump(); hdrCorrupt = true;
await assert.rejects(svc7.runNow(true, true), (e: { code?: string }) => e.code === 'verify_header'); assert.equal(removed.length, 2); hdrCorrupt = false;
t('header mismatch after upload: error, nothing deleted');
bump(); const keepFiles = new Map(pcFiles7); const origList = drive7.list; drive7.list = async (r) => (await origList(r)).filter((f) => !f.name.endsWith('T' + new Date(clock7).toISOString().slice(11, 13) + '-00-00.msbak') || true).filter((f) => !f.id.startsWith('up4'));
await assert.rejects(svc7.runNow(true, true), (e: { code?: string }) => e.code === 'verify_missing'); drive7.list = origList; assert.equal(removed.length, 2); void keepFiles;
t('uploaded file not found on Drive: error, nothing deleted');
// quick_check failure -> no upload
// The backup service must see a database whose quick_check reports damage, and everything else must still work: a spread
// of a native handle loses its prototype methods, so the real handle is proxied instead.
const upBefore = upN;
(svc7 as unknown as { db: unknown }).db = new Proxy(live7.db as object, {
  get: (target, prop, receiver) => (prop === 'pragma' ? (q: string) => (/quick_check/.test(q) ? [{ quick_check: 'row 1 missing' }] : (target as { pragma: (s: string) => unknown }).pragma(q)) : Reflect.get(target, prop, receiver)),
}) as never;
bump(); await assert.rejects(svc7.runNow(true, true), (e: { code?: string }) => e.code === 'db_check_failed'); assert.equal(upN, upBefore); assert.equal(removed.length, 2);
t('quick_check failure: nothing uploaded, nothing deleted');
live7.close();

console.log(`\nandroidRestore_smoke: ALL ${passed} GROUPS PASSED`);
