// Run: npx tsx tests/schema60_smoke.ts — Windows preserves Android migration 060 and adds schema 61 locally.
//
// 060 ships on the phone first, so a phone database or backup arrives at schema 60 while this build is still at 059.
// The Windows copy of the file is byte-identical, so the same schema_migrations row (version 60, same sha256) is what
// the restore path compares against. Without the file the phone's backup is refused as "newer than the program";
// with it the backup restores and the index is built here, over the rows that came with it.
//
// This smoke proves the three things that matter on this side: the file is the same bytes as the phone's, running it
// twice on a database that already has rows is safe, and the search returns exactly the same rows as before it existed.
// Then the cross-restore: a schema-60 Android backup is refused by the 059 migration set and accepted/upgraded by 060+061.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase, type Db } from '../backend/src/core/database/connection';
import { FileKeyringStore, KeyManager, SafeStorageKeyProvider, type SafeStorageLike } from '../backend/src/core/database/keyManager';
import { APP_SCHEMA_MAX, loadMigrationFiles, migrate } from '../backend/src/core/database/migrator';
import { applyPendingRestore, hasPendingRestore, stageRestore } from '../backend/src/core/database/restore';
import { deriveAndroidKey, normalizePin, type BackupKdf } from '../backend/src/modules/settings/backupFormat';
import { RepairRepository } from '../backend/src/modules/devices/devices.repository';

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '../backend/src/migrations');
const PIN = '0420';
/** sha256 of 060_repairs_search_fts.sql: the same file the phone applies, byte for byte. */
const SHA_060 = '24e4aa7340d1241435b76837abda6949977f68fc7af086ff8278d5f2aebba76e';
/** checksum of the additive, audit-preserving sync_waiting closure migration. */
const SHA_061 = '66ed0424ec5b2d2512797825c4d2bef8c36a6a9e98e7a86071ad6a1e44a597f0';
let passed = 0;
const t = (s: string): void => { passed++; console.log(`  ✓ ${s}`); };
const tmp = (p: string): string => fs.mkdtempSync(path.join(os.tmpdir(), p));
const count = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };

/** The migrations up to `upTo`, copied to a temp folder: what an older build of this program carries. */
function migrationsUpTo(upTo: number): string {
  const dir = tmp('mig-');
  for (const f of fs.readdirSync(migrationsDir)) {
    const m = /^(\d{3,})_/.exec(f);
    if (m && Number(m[1]) <= upTo) fs.copyFileSync(path.join(migrationsDir, f), path.join(dir, f));
  }
  return dir;
}

const MODELS = ['Samsung A 12', 'iPhone 12 Pro', 'Nokia 250', 'Xiaomi Redmi Note 12', 'Oppo A 12'];
const PROBLEMS = ['شاشة مكسورة', 'بطارية تالفة', 'شاحن لا يعمل', 'شاشة مكسورة بالكامل', 'منفذ الشحن تالف'];

/** The shop's rows, the same shape the phone writes. */
function seed(db: Db, rows: number): void {
  const cust = db.prepare('INSERT INTO customers(name) VALUES (?)');
  db.transaction(() => { for (let c = 1; c <= 400; c++) cust.run(c === 1 ? 'عميل تجريبي' : `عميل ${c}`); })();
  const ins = db.prepare(`INSERT INTO repairs(repair_number, device_code, customer_id, device_model, problem, parts_total, labor_cost, discount, total, status, received_at)
    VALUES (?,?,?,?,?,0,100,0,100,?,?)`);
  db.transaction(() => {
    for (let i = 1; i <= rows; i++) {
      ins.run(i, `DV-${String(i).padStart(4, '0')}`, (i % 400) + 1, MODELS[i % 5]!, PROBLEMS[i % 5]!,
        (['in_repair', 'ready', 'delivered'] as const)[i % 3]!, `2026-01-${String((i % 28) + 1).padStart(2, '0')}T10:00:00.000Z`);
    }
  })();
  // fixtures: the number 250 in a model name, «شاشة» split so «شاش» matches inside the word, and a tombstone
  db.prepare(`UPDATE repairs SET device_model = 'Nokia 250' WHERE device_code = 'DV-0251'`).run();
  db.prepare(`UPDATE repairs SET problem = 'ZZZboundary' WHERE device_code = 'DV-1555'`).run();
  db.prepare(`UPDATE repairs SET deleted_at = '2026-01-05T00:00:00.000Z' WHERE device_code = 'DV-0007'`).run();
}

/** The queries a technician actually types, including the two cases a wrong index would break first. */
const QUERIES = ['شاش', 'شاشة', 'عميل 12', '250', '1555', 'A 12', 'A12', 'DV-0012', '12', 'QWXZ', '%', ''];
function search(db: Db): Array<{ q: string; ids: number[]; total: number }> {
  const repo = new RepairRepository(db);
  return QUERIES.map((q) => { const r = repo.list({ q }); return { q, ids: r.rows.map((x) => x.id), total: r.total }; });
}

// ---------- [1] the file, the pin, the schema ceiling ----------
{
  const files = loadMigrationFiles(migrationsDir);
  const m60 = files.find((m) => m.version === 60);
  const m61 = files.find((m) => m.version === 61);
  assert.ok(m60, '060_repairs_search_fts.sql is missing');
  assert.equal(m60!.checksum, SHA_060);
  assert.equal(m60!.file, '060_repairs_search_fts.sql');
  assert.deepEqual(m60!.requires, ['fts5-trigram']);
  assert.ok(m61, '061_sync_waiting_close.sql is missing');
  assert.equal(m61!.checksum, SHA_061);
  assert.equal(m61!.file, '061_sync_waiting_close.sql');
  assert.deepEqual(m61!.requires, []);
  const pins = (JSON.parse(fs.readFileSync(path.join(migrationsDir, 'checksums.json'), 'utf8')) as { pinned: Record<string, string> }).pinned;
  assert.equal(pins['060_repairs_search_fts.sql'], SHA_060);
  assert.equal(pins['061_sync_waiting_close.sql'], SHA_061);
  assert.equal(APP_SCHEMA_MAX, 61);
  assert.equal(files[files.length - 1]!.version, APP_SCHEMA_MAX);
  t('060 stays pinned and byte-identical to the phone; 061 adds reversible wait-row markers, and schema max matches');
}

// ---------- [2] twice on a database that already has rows, and the search does not move ----------
const populated = (): { db: Db; before: Array<{ q: string; ids: number[]; total: number }> } => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  migrate({ db, dir: migrationsUpTo(59), capabilities: caps });      // the build before 060
  seed(db, 3000);
  return { db, before: search(db) };                                 // no index yet: the LIKE search
};
{
  const { db, before } = populated();
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'repairs_fts'"), 0);
  const run = migrate({ db, dir: migrationsDir, capabilities: caps });
  assert.deepEqual(run.applied, ['060_repairs_search_fts.sql', '061_sync_waiting_close.sql']);
  assert.equal(run.currentVersion, 61);
  const repairs = count(db, 'SELECT COUNT(*) AS n FROM repairs');
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM repairs_fts'), repairs);
  const after = search(db);
  assert.deepEqual(after, before);                                    // same ids, same order, same totals
  t(`060 applies over ${repairs} existing repairs and the search returns exactly what it returned before it`);

  // the migration is retried whenever it did not get applied: run it again on the same populated database
  db.prepare('DELETE FROM schema_migrations WHERE version = 60').run();
  const again = migrate({ db, dir: migrationsDir, capabilities: caps });
  assert.deepEqual(again.applied, ['060_repairs_search_fts.sql']);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM repairs_fts'), repairs);   // emptied and refilled, never doubled
  assert.deepEqual(search(db), before);
  const third = migrate({ db, dir: migrationsDir, capabilities: caps });
  assert.deepEqual(third.applied, []);
  t('a second run on the populated database refills the index instead of doubling it, and a third applies nothing');

  // the index is kept in step by the table itself
  const id = Number(db.prepare(`INSERT INTO repairs(repair_number, device_code, customer_id, device_model, problem, parts_total, labor_cost, discount, total, status, received_at)
    VALUES (90001, 'DV-9001', 1, 'Oppo A 12', 'لوحة Wq8', 0, 100, 0, 100, 'in_repair', '2026-02-01T00:00:00.000Z')`).run().lastInsertRowid);
  const find = (q: string): number[] => new RepairRepository(db).list({ q }).rows.map((r) => r.id);
  assert.ok(find('Wq8').includes(id));
  db.prepare(`UPDATE repairs SET problem = 'بطارية Rq9' WHERE id = ?`).run(id);
  assert.ok(find('Rq9').includes(id));
  assert.deepEqual(find('Wq8'), []);
  db.prepare('DELETE FROM repairs WHERE id = ?').run(id);
  assert.deepEqual(find('Rq9'), []);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM repairs_fts'), repairs);
  t('insert, update and delete keep the index in step');
  db.close();
}

// ---------- [3] a runtime without FTS5 still opens, and the search still works ----------
{
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  const plain = { sqliteVersion: '3.30', fts5: false, fts5Trigram: false };
  const run = migrate({ db, dir: migrationsDir, capabilities: plain });
  assert.deepEqual(run.skipped, ['007_search_fts.sql', '060_repairs_search_fts.sql']);
  assert.ok(run.applied.includes('061_sync_waiting_close.sql'));
  assert.equal(run.currentVersion, 61);
  seed(db, 200);
  assert.ok(new RepairRepository(db).list({ q: 'شاش' }).total > 0);
  t('without fts5-trigram the index is skipped, not failed, and the search still finds rows');
  db.close();
}

// ---------- [4] cross-restore: the phone's schema-60 backup ----------
const fakeSafeStorage = (secret: string): SafeStorageLike => ({
  isEncryptionAvailable: () => true,
  encryptString: (p) => Buffer.from(`${secret}:${p}`),
  decryptString: (b) => { const s = b.toString(); if (!s.startsWith(`${secret}:`)) throw new Error('wrong user'); return s.slice(secret.length + 1); },
});
function bootPc(name: string) {
  const dataDir = tmp(`${name}-`);
  const store = new FileKeyringStore(path.join(dataDir, 'config.json'));
  const keys = new KeyManager(store, [new SafeStorageKeyProvider(fakeSafeStorage(name))]);
  const dbPath = path.join(dataDir, 'shop.db');
  const { key } = keys.resolveForDatabase(fs.existsSync(dbPath));
  const app = openDatabase({ path: dbPath, key });
  migrate({ db: app.db, dir: migrationsDir, capabilities: app.capabilities });
  app.close();
  return { dataDir, store, dbPath, seal: (k: Buffer) => keys.sealExisting(k), reopenKey: () => new KeyManager(store, [new SafeStorageKeyProvider(fakeSafeStorage(name))]).resolveForDatabase(true).key };
}
/** A phone database at `upTo`, encrypted with the PIN-derived key, with the shop's rows in it. */
function phoneDb(a: { key: Buffer; upTo: number; rows: number }): { dbPath: string } {
  const dir = tmp('android-');
  const dbPath = path.join(dir, 'shop.db');
  const app = openDatabase({ path: dbPath, key: a.key });
  migrate({ db: app.db, dir: migrationsUpTo(a.upTo), capabilities: app.capabilities });
  seed(app.db, a.rows);
  app.db.pragma('wal_checkpoint(TRUNCATE)');
  app.close();
  return { dbPath };
}
/** A v2 .msbak exactly as documented: magic, uint32 BE header length, JSON header, database bytes. */
function writeAndroidV2(a: { dbPath: string; outPath: string; salt: Buffer; schemaVersion: number }): void {
  const bytes = fs.readFileSync(a.dbPath);
  const kdf: BackupKdf = { name: 'scrypt', N: 32768, r: 8, p: 1, salt: a.salt.toString('base64') };
  const header = { v: 2, createdAt: new Date().toISOString(), kdf, dbBytes: bytes.length,
    dbSha256: crypto.createHash('sha256').update(bytes).digest('hex'), platform: 'android', schemaVersion: a.schemaVersion };
  const hb = Buffer.from(JSON.stringify(header), 'utf8');
  const len = Buffer.alloc(4); len.writeUInt32BE(hb.length);
  fs.writeFileSync(a.outPath, Buffer.concat([Buffer.from('MSBAK001'), len, hb, bytes]));
}
{
  const salt = crypto.randomBytes(16);
  const kdf: BackupKdf = { name: 'scrypt', N: 32768, r: 8, p: 1, salt: salt.toString('base64') };
  const pinKey = deriveAndroidKey(kdf, PIN);
  const phone = phoneDb({ key: pinKey, upTo: 60, rows: 1500 });
  const file = path.join(tmp('v60-'), 'android-backup-2026-12-24T20-00-00.msbak');
  writeAndroidV2({ dbPath: phone.dbPath, outPath: file, salt, schemaVersion: 60 });
  const phoneRows = (() => { const app = openDatabase({ path: phone.dbPath, key: pinKey }); const n = count(app.db, 'SELECT COUNT(*) AS n FROM repairs'); app.close(); return n; })();

  // The 059 migration set refuses it: this file's migration ceiling does not contain the phone's schema 60.
  const pcOld = bootPc('pc-old');
  assert.throws(() => stageRestore({ dataDir: pcOld.dataDir, backupFile: file, password: PIN, sourceName: path.basename(file), sealKey: pcOld.seal, migrationsDir: migrationsUpTo(59) }),
    /أحدث من البرنامج/);
  assert.equal(hasPendingRestore(pcOld.dataDir), false);
  t('a schema-60 phone backup is refused by a build that only carries 059: "newer than the program", nothing staged');

  // with 060 and 061 in the build, the same file restores, upgrades to 61, and keeps the phone's rows
  const pc = bootPc('pc60');
  stageRestore({ dataDir: pc.dataDir, backupFile: file, password: normalizePin('٠٤٢٠'), sourceName: path.basename(file), sealKey: pc.seal, migrationsDir });
  assert.equal(hasPendingRestore(pc.dataDir), true);
  const applied = applyPendingRestore({ dataDir: pc.dataDir, store: pc.store });
  assert.equal(applied.applied, true, JSON.stringify(applied));
  const db = openDatabase({ path: pc.dbPath, key: pc.reopenKey() });
  const qc = db.db.pragma('quick_check') as Array<Record<string, string>>;
  assert.ok(qc.every((r) => Object.values(r)[0] === 'ok'));
  const upgrade = migrate({ db: db.db, dir: migrationsDir, capabilities: db.capabilities });
  assert.deepEqual(upgrade.applied, ['061_sync_waiting_close.sql']);
  assert.equal(upgrade.currentVersion, 61);
  assert.equal(count(db.db, 'SELECT MAX(version) AS n FROM schema_migrations'), 61);
  assert.equal(count(db.db, 'SELECT COUNT(*) AS n FROM repairs'), phoneRows);
  assert.equal(count(db.db, 'SELECT COUNT(*) AS n FROM repairs_fts'), phoneRows);   // built here, over the phone's rows
  const nothing = migrate({ db: db.db, dir: migrationsDir, capabilities: db.capabilities });
  assert.deepEqual(nothing.applied, []); assert.equal(nothing.currentVersion, 61);
  const search60 = new RepairRepository(db.db);
  assert.ok(search60.list({ q: 'شاش' }).total > 0);
  assert.ok(search60.list({ q: '250' }).rows.some((r) => r.deviceCode === 'DV-0251'));
  db.close();
  t(`a schema-60 phone backup restores on this build, upgrades to 61 with its ${phoneRows} repairs, and keeps the search index`);

  // one above the ceiling is still refused: the door opened by exactly one version
  const salt62 = crypto.randomBytes(16);
  const key62 = deriveAndroidKey({ name: 'scrypt', N: 32768, r: 8, p: 1, salt: salt62.toString('base64') }, PIN);
  const phone62 = phoneDb({ key: key62, upTo: 61, rows: 5 });
  const db62 = openDatabase({ path: phone62.dbPath, key: key62 });
  db62.db.prepare('INSERT INTO schema_migrations (version, name, checksum) VALUES (62, ?, ?)').run('future', 'x');
  db62.db.pragma('wal_checkpoint(TRUNCATE)');
  db62.close();
  const file62 = path.join(tmp('v62-'), 'android-backup-2026-12-25T08-00-00.msbak');
  writeAndroidV2({ dbPath: phone62.dbPath, outPath: file62, salt: salt62, schemaVersion: 62 });
  const pc62 = bootPc('pc62');
  assert.throws(() => stageRestore({ dataDir: pc62.dataDir, backupFile: file62, password: PIN, sourceName: 'x', sealKey: pc62.seal, migrationsDir }),
    /أحدث من البرنامج/);
  t('a schema-62 backup is still refused: this build accepts exactly the version it carries');
}

console.log(`\nschema60_smoke: ${passed} checks passed`);
