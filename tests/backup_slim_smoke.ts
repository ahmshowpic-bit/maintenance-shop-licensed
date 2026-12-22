// Run: npx tsx tests/backup_slim_smoke.ts — a backup carries the shop, not the sync bookkeeping.
// The journal, the display logs and the transfer scratch are left out of the copy; identity, baselines, provenance
// and the position stay. The live database is only read, and an older (non-slim) file still restores unchanged.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../backend/src/core/database/connection';
import { FileKeyringStore, KeyManager, SafeStorageKeyProvider, type SafeStorageLike } from '../backend/src/core/database/keyManager';
import { migrate } from '../backend/src/core/database/migrator';
import { writeBackup, extractBackup, readBackupHeader } from '../backend/src/modules/settings/backupFormat';
import { slimBackupCopy, BACKUP_EXCLUDED_TABLES } from '../backend/src/core/database/backupSlim';

const here = path.dirname(fileURLToPath(import.meta.url));
let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const fakeSafe = (): SafeStorageLike => ({ isEncryptionAvailable: () => true, encryptString: (p) => Buffer.from('S:' + p), decryptString: (b) => b.toString().slice(2) });
const mb = (b: number): string => `${(b / 1048576).toFixed(2)} MB`;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-slim-'));
const keys = new KeyManager(new FileKeyringStore(path.join(dir, 'config.json')), [new SafeStorageKeyProvider(fakeSafe())]);
const dbPath = path.join(dir, 'shop.db'); const { key } = keys.resolveForDatabase(false);
const app = openDatabase({ path: dbPath, key });
migrate({ db: app.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app.capabilities });
const db = app.db;

// --- a small shop (the data a backup exists for) ------------------------------------------------------------
db.prepare("INSERT INTO customers (id, name, phone) VALUES (1, 'محمد سيد', '01000000001')").run();
db.prepare("INSERT INTO items (id, name, name_norm, category_id, purchase_price, sell_price, search_text) VALUES (1, 'شاشة iPhone 12', 'شاشةiphone12', 1, 400000, 550000, 'شاشة iphone 12')").run();
db.prepare("INSERT INTO repairs (id, repair_number, device_code, customer_id, total, parts_total, labor_cost, discount) VALUES (1, 1, 'DV-0001', 1, 0, 0, 0, 0)").run();
db.prepare("UPDATE shop_profile SET name = 'محل الصيانة', phone = '01000000000' WHERE id = 1").run();
// identity + position + baseline + provenance: everything a restore needs to know who it is and what was agreed
db.prepare("UPDATE sync_state SET instance = 'inst-pc-1' WHERE id = 1").run();
db.prepare("UPDATE sync_bootstrap SET state='verified', generation=4, shop_id='shop-1', device_uid='pc-uid', peer_uid='phone-uid', peer_instance='inst-phone', cutoff_seq=10 WHERE id = 1").run();
db.prepare("INSERT INTO settings (key, value) VALUES ('sync_device_uid','dev-uid'), ('sync_device_refresh','refresh-token'), ('sync_shop_id','shop-1'), ('sync_bootstrap_verified_generation','4')").run();
db.prepare("UPDATE sync_uid SET uid = 'uid-repair-1' WHERE tbl = 'repairs' AND local_id = 1").run();
db.prepare("INSERT INTO sync_row (tbl, local_id, snapshot) VALUES ('repairs', 1, ?)").run(JSON.stringify({ id: 1, status: 'ready' }));
db.prepare("INSERT INTO sync_field_state (tbl, local_id, column_name, author, seq, accepted_at) VALUES ('repairs', 1, 'status', 'pc', 3, '2026-12-01T00:00:00Z')").run();
db.prepare("INSERT INTO sync_cursor (peer, instance, seq) VALUES ('android', 'inst-phone', 900)").run();
db.prepare("INSERT INTO sync_applied_change (change_id, peer, seq) VALUES ('chg-1', 'android', 900)").run();
// an OPEN question stays in the backup (it is a decision he has not made yet), a settled one does not
db.prepare("INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, remote_row) VALUES ('repairs', 77, 1, 'changed-here', '{}')").run();
db.prepare("INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, remote_row, resolved_at, resolution) VALUES ('repairs', 78, 1, 'changed-here', '{}', '2026-12-01T00:00:00Z', 'local')").run();
db.prepare("INSERT INTO sync_recent (tbl, local_id, op) VALUES ('repairs', 1, 'update')").run();
db.prepare("INSERT INTO sync_review (tbl, local_id, column_name, reason) VALUES ('repairs', 1, 'status', 'same-field')").run();

// --- the sync machinery that had grown to most of the file -------------------------------------------------
db.pragma('foreign_keys = OFF');
const wire = JSON.stringify({ id: 'pc_inst_1', protocol: 2, batch: JSON.stringify(Array.from({ length: 8 }, (_, i) => ({ seq: i, row: { note: 'x'.repeat(600) } }))) });
db.transaction(() => {
  const ins = db.prepare('INSERT INTO change_log (tbl, row_id, op, sent_at, acked_at, wire_json, row_json, base_json) VALUES (?,?,?,?,?,?,?,?)');
  for (let i = 1; i <= 4000; i++) ins.run('repairs', 1, 'update', '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z', wire, '{"a":1}', '{"a":0}');
})();
db.pragma('wal_checkpoint(TRUNCATE)');
const before = fs.statSync(dbPath).size;
const journalRows = (db.prepare('SELECT count(*) AS n FROM change_log').get() as { n: number }).n;
console.log(`  live database ${mb(before)}, change_log ${journalRows} rows`);
assert.ok(before > 8 * 1048576, 'the test database must be dominated by the journal');

// --- the two backups --------------------------------------------------------------------------------------
const plainOut = path.join(dir, 'plain.msbak');
const slimOut = path.join(dir, 'slim.msbak');
const plainHeader = writeBackup({ dbPath, outPath: plainOut, key, password: '1234' });
const slimHeader = writeBackup({ dbPath, outPath: slimOut, key, password: '1234', slim: (copy) => slimBackupCopy(copy, key) });
const plainBytes = fs.statSync(plainOut).size, slimBytes = fs.statSync(slimOut).size;
console.log(`  plain ${mb(plainBytes)}  →  slim ${mb(slimBytes)}`);
assert.equal(plainHeader.slim, undefined);
assert.equal(slimHeader.slim, true);
assert.ok(slimBytes < plainBytes / 4, 'the slim copy must be a small fraction of the plain one');
t('the slim copy drops the journal and the file shrinks with it');

// the live database was only read
assert.equal((db.prepare('SELECT count(*) AS n FROM change_log').get() as { n: number }).n, journalRows);
assert.equal(fs.statSync(dbPath).size, before);
t('the live database is untouched');

// --- what the slim file still carries ---------------------------------------------------------------------
const h = readBackupHeader(slimOut).header;
assert.equal(h.v, 1); assert.equal(h.slim, true);
assert.equal(h.dbBytes, slimBytes - (12 + Buffer.byteLength(JSON.stringify(h))));
t('the header still describes the database bytes exactly');

const staged = path.join(dir, 'restored.db');
const { key: restoredKey, header } = extractBackup(slimOut, '1234', staged);
assert.deepEqual(restoredKey, key, 'the key still unwraps from the password');
assert.equal(header.dbBytes, h.dbBytes);
const r = openDatabase({ path: staged, key: restoredKey, readonly: true });
try {
  const q = r.db.pragma('quick_check') as Array<Record<string, string>>;
  assert.ok(q.every((x) => Object.values(x)[0] === 'ok'), 'the restored copy is a healthy database');
  const one = <T>(sql: string): T => r.db.prepare(sql).get() as T;
  const count = (sql: string): number => (one<{ n: number }>(sql)).n;
  // the shop is all there
  assert.equal(count('SELECT count(*) AS n FROM customers'), 1);
  assert.equal(count('SELECT count(*) AS n FROM items'), 1);
  assert.equal(count('SELECT count(*) AS n FROM repairs'), 1);
  assert.equal(one<{ name: string }>('SELECT name FROM shop_profile WHERE id = 1').name, 'محل الصيانة');
  // the machinery is not
  for (const tbl of BACKUP_EXCLUDED_TABLES) assert.equal(count(`SELECT count(*) AS n FROM ${tbl}`), 0, `${tbl} must be empty`);
  assert.equal(count("SELECT count(*) AS n FROM sync_conflict WHERE resolved_at IS NOT NULL"), 0);
  assert.equal(count('SELECT count(*) AS n FROM sync_conflict'), 1, 'the open question travels');
  // identity, baseline, provenance and position do
  assert.equal(one<{ instance: string }>('SELECT instance FROM sync_state WHERE id = 1').instance, 'inst-pc-1');
  assert.equal(one<{ state: string }>('SELECT state FROM sync_bootstrap WHERE id = 1').state, 'verified');
  assert.equal(one<{ uid: string }>("SELECT uid FROM sync_uid WHERE tbl = 'repairs' AND local_id = 1").uid, 'uid-repair-1');
  assert.equal(count('SELECT count(*) AS n FROM sync_row'), 1);
  assert.equal(count('SELECT count(*) AS n FROM sync_field_state'), 1);
  assert.equal(count('SELECT count(*) AS n FROM sync_cursor'), 1);
  assert.equal(count('SELECT count(*) AS n FROM sync_applied_change'), 1);
  assert.equal(one<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_device_refresh'").value, 'refresh-token');
  t('the restored copy: all shop rows, no journal, and every identity row the exchange needs');

  // the schema is complete, so nothing has to be re-created on a restore
  const tables = new Set((r.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((x) => x.name));
  for (const tbl of BACKUP_EXCLUDED_TABLES) assert.ok(tables.has(tbl), `${tbl} must still exist (empty), not be dropped`);
  assert.ok(tables.has('items_fts'), 'the search index survives');
  t('the file is a complete database: the empty tables exist, so migrations do not re-run');
} finally { r.close(); }

// --- an older file still restores exactly as it was --------------------------------------------------------
const oldStaged = path.join(dir, 'old.db');
extractBackup(plainOut, '1234', oldStaged);
const o = openDatabase({ path: oldStaged, key, readonly: true });
try {
  const c = (o.db.prepare('SELECT count(*) AS n FROM change_log').get() as { n: number }).n;
  assert.equal(c, journalRows, 'a non-slim file keeps its journal');
  assert.equal((o.db.prepare("SELECT count(*) AS n FROM sync_conflict WHERE resolved_at IS NOT NULL").get() as { n: number }).n, 1);
  t('an older (non-slim) backup still restores byte-for-byte as it was');
} finally { o.close(); }

console.log(`\nbackup slim: ${n} checks green`);
