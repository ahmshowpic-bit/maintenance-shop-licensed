// Run: npx tsx tests/sqlcipher4_smoke.ts — a REAL SQLCipher 4 layout file (what the Android app writes) is restored on Windows.
// The file is generated here (engine "legacy=4" mode = SQLCipher 4 layout); no sample file and no real password is used.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase } from '../backend/src/core/database/connection';
import { FileKeyringStore, KeyManager, SafeStorageKeyProvider } from '../backend/src/core/database/keyManager';
import { migrate } from '../backend/src/core/database/migrator';
import { applyPendingRestore, stageRestore } from '../backend/src/core/database/restore';
import { deriveAndroidKey, type BackupKdf } from '../backend/src/modules/settings/backupFormat';

const here = path.dirname(fileURLToPath(import.meta.url)); const mig = path.join(here, '../backend/src/migrations');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlc4-'));
const PIN = String(1000 + crypto.randomInt(9000));                      // random throwaway, never written anywhere
const salt = crypto.randomBytes(16);
const kdf: BackupKdf = { name: 'scrypt', N: 32768, r: 8, p: 1, salt: salt.toString('base64') };
const key = deriveAndroidKey(kdf, PIN);
// 1. a normal Windows-layout DB with the schema, then re-encrypt it into the SQLCipher 4 layout (like the phone's file)
const src = path.join(tmp, 'phone.db');
const a = openDatabase({ path: src, key }); migrate({ db: a.db, dir: mig, capabilities: a.capabilities });
a.db.prepare(`INSERT INTO customers (name, phone) VALUES ('عميل اختبار', '01000000001')`).run();
a.db.pragma('wal_checkpoint(TRUNCATE)'); a.db.pragma('journal_mode = DELETE'); a.close();
{
  const d = new Database(src); d.pragma(`cipher='sqlcipher'`); d.pragma(`key="x'${key.toString('hex')}'"`); d.pragma('legacy = 4'); d.pragma(`rekey="x'${key.toString('hex')}'"`); d.close();
}
// the file must NOT open the plain Windows way (that is the bug this guards), but must open in SQLCipher 4 mode
assert.throws(() => openDatabase({ path: src, key, readonly: true }));
{ const d = new Database(src, { readonly: true }); d.pragma(`cipher='sqlcipher'`); d.pragma('legacy = 4'); d.pragma(`key="x'${key.toString('hex')}'"`); assert.ok(d.prepare('SELECT count(*) c FROM sqlite_master').get()); d.close(); }
console.log('  ✓ generated file is SQLCipher 4 layout (does not open with the default Windows mode)');
// 2. wrap as .msbak v2
const bytes = fs.readFileSync(src);
const header = { v: 2, createdAt: new Date().toISOString(), kdf, platform: 'android', schemaVersion: 18, dbBytes: bytes.length, dbSha256: crypto.createHash('sha256').update(bytes).digest('hex') };
const hb = Buffer.from(JSON.stringify(header)); const len = Buffer.alloc(4); len.writeUInt32BE(hb.length);
const msbak = path.join(tmp, 'phone.msbak'); fs.writeFileSync(msbak, Buffer.concat([Buffer.from('MSBAK001'), len, hb, bytes]));
// 3. restore on a "PC"
const ss = { isEncryptionAvailable: () => true, encryptString: (p: string) => Buffer.from('s:' + p), decryptString: (b: Buffer) => b.toString().slice(2) };
const dataDir = path.join(tmp, 'pc'); fs.mkdirSync(dataDir);
const store = new FileKeyringStore(path.join(dataDir, 'config.json')); const keys = new KeyManager(store, [new SafeStorageKeyProvider(ss)]);
const dbPath = path.join(dataDir, 'shop.db'); const { key: pcKey } = keys.resolveForDatabase(false);
const pc = openDatabase({ path: dbPath, key: pcKey }); migrate({ db: pc.db, dir: mig, capabilities: pc.capabilities }); pc.close();
const wrong = PIN === '0000' ? '1111' : '0000';
assert.throws(() => stageRestore({ dataDir, backupFile: msbak, password: wrong, sourceName: 'x', sealKey: (k) => keys.sealExisting(k), migrationsDir: mig }), /الرقم السري غلط/);
console.log('  ✓ wrong PIN still refused with the same message');
stageRestore({ dataDir, backupFile: msbak, password: PIN, sourceName: 'phone.msbak', sealKey: (k) => keys.sealExisting(k), migrationsDir: mig });
const ap = applyPendingRestore({ dataDir, store }); assert.equal(ap.applied, true, JSON.stringify(ap));
const k2 = new KeyManager(store, [new SafeStorageKeyProvider(ss)]).resolveForDatabase(true).key;
const db = openDatabase({ path: dbPath, key: k2 });
assert.deepEqual(db.db.pragma('quick_check'), [{ quick_check: 'ok' }]);
assert.equal((db.db.prepare(`SELECT name FROM customers WHERE phone='01000000001'`).get() as { name: string }).name, 'عميل اختبار');
assert.equal((db.db.prepare(`SELECT COUNT(*) n FROM sqlite_master WHERE name='v_repair_financials'`).get() as { n: number }).n, 1);
db.close();
assert.equal(fs.readFileSync(msbak).length, bytes.length + 12 + hb.length + 0, 'the source backup file is untouched');
console.log('  ✓ restored: opens natively, quick_check ok, data and views present'); console.log('sqlcipher4_smoke: ALL OK');
