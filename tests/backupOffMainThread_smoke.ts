// Run: npx tsx tests/backupOffMainThread_smoke.ts — everything a backup does that used to run on the thread serving the
// screens now runs beside it, and the copies it writes are the same copies: complete, restorable, and only under a backup's
// name when they are finished. Against a local database, no network.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3-multiple-ciphers';
import { openDatabase, type Db } from '../backend/src/core/database/connection';
import { FileKeyringStore, KeyManager, SafeStorageKeyProvider, type SafeStorageLike } from '../backend/src/core/database/keyManager';
import { migrate } from '../backend/src/core/database/migrator';
import { ANY_BACKUP_NAME, extractBackup, readBackupHeader } from '../backend/src/modules/settings/backupFormat';
import { BackupService } from '../backend/src/modules/settings/backup.service';
import { CloudBackupService, FIRST_CHECK_MS, dataSignature } from '../backend/src/modules/settings/cloudBackup.service';
import { packBackupOffThread, signatureOffThread } from '../electron/backupPack';

const here = path.dirname(fileURLToPath(import.meta.url));
let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const fakeSafe = (): SafeStorageLike => ({ isEncryptionAvailable: () => true, encryptString: (p) => Buffer.from('S:' + p), decryptString: (b) => b.toString().slice(2) });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'off-main-thread-'));
const keys = new KeyManager(new FileKeyringStore(path.join(dir, 'config.json')), [new SafeStorageKeyProvider(fakeSafe())]);
const dbPath = path.join(dir, 'shop.db'); const { key } = keys.resolveForDatabase(false);
const app = openDatabase({ path: dbPath, key });
migrate({ db: app.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app.capabilities });

// A shop the size of his: a few real rows in the tables a verdict is asked about, and enough bulk that packing and
// fingerprinting cost what they cost on the real database.
app.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد علي', '01000000001')").run();
app.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, problem, labor_cost, total) VALUES (1, 'DV-0001', 1, 'شاشة مكسورة', 100, 100)").run();
app.db.prepare("INSERT INTO settings (key, value) VALUES ('shop_name', 'مركز الصيانة') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
app.db.prepare("INSERT INTO settings (key, value) VALUES ('last_manager_login_at', '2026-12-24T10:00:00.000Z') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
app.db.pragma('foreign_keys = OFF');
app.db.transaction(() => {
  const ins = app.db.prepare('INSERT INTO sync_row (tbl, local_id, snapshot, peer, peer_seq, peer_instance) VALUES (?,?,?,?,?,?)');
  const snap = JSON.stringify({ id: 1, device_code: 'DV-0123', status: 'ready', note: 'x'.repeat(300), price: 45000 });
  for (let i = 0; i < 60_000; i++) ins.run('repairs', i + 1, snap, 'peer-1', i, 'inst');
})();
app.db.pragma('wal_checkpoint(TRUNCATE)');
const dbBytes = fs.statSync(dbPath).size;
const worker = path.join(here, '../electron/backup-worker.ts');
const exec = { execArgv: process.execArgv };

/**
 * The longest stretch the serving thread went without a turn, measured by a heartbeat that must fire every 5 ms. Work that
 * waits on another thread lets the heartbeat run; work done inline is one synchronous slice, so for that case the call's own
 * duration is the block (see inlineBlock below).
 */
async function longestBlock(work: () => Promise<unknown>): Promise<number> {
  let worst = 0; let last = Date.now();
  const iv = setInterval(() => { const now = Date.now(); worst = Math.max(worst, now - last); last = now; }, 5);
  try { await work(); } finally { clearInterval(iv); }
  return worst;
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// 1. A copy that is killed never wears a backup's name, and the next run writes a good one.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const killedOut = path.join(dir, 'backups', 'backup-2026-12-24T21-00-00.msbak');
await assert.rejects(
  packBackupOffThread({ dbPath, outPath: killedOut, key, password: '1234', now: new Date() }, worker, { ...exec, timeoutMs: 120 }),
  (e: { code?: string }) => e.code === 'pack_timeout',
  'the copy was killed in the middle (a program closed, a machine switched off)',
);
assert.ok(!fs.existsSync(killedOut), 'nothing wears the backup name');
const leftovers = fs.existsSync(path.dirname(killedOut)) ? fs.readdirSync(path.dirname(killedOut)) : [];
assert.ok(leftovers.every((f) => !ANY_BACKUP_NAME.test(f)), `only a part is left behind: ${leftovers.join(', ') || 'nothing'}`);
assert.ok(leftovers.every((f) => /\.(part|tmp)$/.test(f)), 'every leftover is a .part or a .tmp, which every reader ignores');
const good = await packBackupOffThread({ dbPath, outPath: killedOut, key, password: '1234', now: new Date('2026-12-24T21:00:00Z') }, worker, exec);
assert.ok(fs.existsSync(killedOut), 'the next run finishes the copy under its real name');
/** A v3 payload is the PLAINTEXT image (the phone's own container): it opens with no key, as the restore path stages it. */
const openPlain = (file: string): Database.Database => new Database(file, { readonly: true });
const restored = path.join(dir, 'restored.db');
assert.equal(extractBackup(killedOut, '1234', restored).header.v, 3);
const back = openPlain(restored);
assert.ok((back.prepare('SELECT count(*) n FROM repairs').get() as { n: number }).n === 1, 'the copy carries the shop');
back.close();
t(`a killed copy leaves only a part, and the next one is complete (${(good.bytes / 1048576).toFixed(1)} MB)`);

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// 2. The write-ahead log is folded on the worker — and when a reader blocks it, the copy is still complete.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
assert.equal(good.checkpoint, 'ok', 'on a quiet shop the worker folds the log itself');
// a second connection holding a read snapshot is what made the main-thread checkpoint wait: it is exactly the state a
// screen in the middle of a long list leaves behind
const reader = openDatabase({ path: dbPath, key });
reader.db.exec('BEGIN');
reader.db.prepare('SELECT count(*) FROM repairs').get();
app.db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, problem, labor_cost, total) VALUES (2, 'DV-0002', 1, 'بطارية', 200, 200)").run();
const blockedOut = path.join(dir, 'backups', 'backup-2026-12-24T21-05-00.msbak');
const blocked = await packBackupOffThread({ dbPath, outPath: blockedOut, key, password: '1234', now: new Date() }, worker, exec);
assert.notEqual(blocked.checkpoint, 'ok', `a blocked fold is a recorded outcome, not a wait (${blocked.checkpoint})`);
const blockedRestored = path.join(dir, 'blocked.db');
extractBackup(blockedOut, '1234', blockedRestored);
const copy = openPlain(blockedRestored);
const inCopy = (copy.prepare('SELECT count(*) n FROM repairs WHERE device_code = ?').get('DV-0002') as { n: number }).n;
copy.close();
assert.equal(inCopy, 1, 'the row saved while the log could not be folded is IN the copy');
reader.db.exec('ROLLBACK'); reader.close();
t(`a log a reader blocks (${blocked.checkpoint}, ${blocked.checkpointMs} ms) still gives a complete copy`);

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// 3. The local copy runs on the worker too, and is the same file it always was.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const backupsDir = path.join(dir, 'local-backups');
const settingsStub = { set: (): void => undefined } as never;
const local = new BackupService(app.db, { dbPath, dir: backupsDir, key,
  packBackup: (job) => packBackupOffThread(job, worker, exec) }, settingsStub);
const offThreadStart = Date.now();
const offThread = await longestBlock(() => local.create('1234'));
const offThreadWall = Date.now() - offThreadStart;
const inlineLocal = new BackupService(app.db, { dbPath, dir: path.join(dir, 'inline-backups'), key }, settingsStub);
// The inline path is one synchronous slice with nothing to wait on: its own duration IS how long a screen would have waited.
const inlineStartWall = Date.now();
await inlineLocal.create('1234');
const inlineBlock = Date.now() - inlineStartWall;
const localFile = path.join(backupsDir, local.list()[0]!.name);
extractBackup(localFile, '1234', path.join(dir, 'local-restored.db'));
const localCopy = openPlain(path.join(dir, 'local-restored.db'));
assert.equal((localCopy.prepare('SELECT count(*) n FROM repairs').get() as { n: number }).n, 2, 'the local copy carries the shop');
localCopy.close();
assert.ok(offThread < inlineBlock, `the button no longer blocks the screen (worker ${offThread} ms, inline ${inlineBlock} ms)`);
assert.ok(offThread < 120, `the serving thread was never held long (${offThread} ms)`);
console.log(`     local copy (db ${(dbBytes / 1048576).toFixed(1)} MB): worker blocked the serving thread ${offThread} ms (${offThreadWall} ms wall), inline blocked it ${inlineBlock} ms`);
// a worker that cannot run must never cost him his copy: the fallback packs here, exactly as the button always did
const broken = new BackupService(app.db, { dbPath, dir: path.join(dir, 'fallback-backups'), key,
  packBackup: async () => { throw Object.assign(new Error('no worker'), { code: 'pack_worker_exit' }); } }, settingsStub);
const fell = await broken.create('1234');
assert.ok(fs.existsSync(path.join(broken.dir, fell.name)), 'a failed worker still leaves him a copy');
t('the local copy is packed on the worker, and a worker that fails still leaves the copy');

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// 4. The fingerprint decides exactly what it decided before, and now it is not read on the serving thread.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The walk as it was written before this change: three hash calls per cell. Kept here as the reference the new one must match. */
async function referenceSignature(db: Db): Promise<string> {
  const h = crypto.createHash('sha256');
  const NOISE_TABLES = new Set(['activity_log', 'security_events']);
  const NOISE_SETTINGS = new Set(['last_manager_login_at', 'last_backup_at', 'backup_claim_day', 'backup_claim_at', 'backup_done_day', 'backup_done_at', 'backup_peer_claim_day', 'backup_peer_claim_at', 'backup_peer_done_day', 'backup_peer_done_at', 'sync_presence_own_at', 'sync_presence_peer_at']);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '%\\_fts%' ESCAPE '\\' ORDER BY name").all() as Array<{ name: string }>;
  for (const { name } of tables) {
    if (NOISE_TABLES.has(name)) continue;
    h.update(`#${name}\u0000`);
    if (name === 'settings') {
      const rows = db.prepare('SELECT key, value FROM settings ORDER BY key').all() as Array<{ key: string; value: string }>;
      for (const r of rows) { if (!NOISE_SETTINGS.has(r.key)) h.update(`${r.key}\u0000${r.value}\u0000`); }
      continue;
    }
    let lastId = 0;
    for (;;) {
      const rows = db.prepare(`SELECT rowid AS __rowid, * FROM "${name}" WHERE rowid > ? ORDER BY rowid LIMIT 2000`).raw().all(lastId) as unknown[][];
      if (!rows.length) break;
      for (const row of rows) {
        lastId = Number(row[0]);
        for (let c = 1; c < row.length; c++) h.update(row[c] === null ? '\u0001' : `\u0002${String(row[c])}`).update('\u0000');
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  return h.digest('hex');
}

const referenceStart = Date.now();
const reference = await referenceSignature(app.db);
const referenceMs = Date.now() - referenceStart;
const inlineStart = Date.now();
const inline = await dataSignature(app.db);
const inlineMs = Date.now() - inlineStart;
assert.equal(inline, reference, 'the cheaper walk hashes exactly the bytes the old one did: same digest, same verdict');
let offThreadSig = '';
const workerBlock = await longestBlock(async () => { offThreadSig = await signatureOffThread({ dbPath, key }, worker, exec); });
assert.equal(offThreadSig, reference, 'the worker reads the same digest as the serving thread');
console.log(`     fingerprint: old walk ${referenceMs} ms, new walk ${inlineMs} ms, worker blocked the serving thread ${workerBlock} ms`);
assert.ok(workerBlock < 120, `the serving thread was not held while the fingerprint was read (${workerBlock} ms)`);
t('the fingerprint is the same digest as before, and no longer read on the serving thread');

/** What the gate decides, case by case: the same table of verdicts the old implementation produced. */
const verdict = async (): Promise<string> => dataSignature(app.db);
const cases: Array<{ what: string; change: () => void; changed: boolean }> = [
  { what: 'a repair edited', changed: true, change: () => { app.db.prepare("UPDATE repairs SET problem = 'بطارية تالفة' WHERE repair_number = 1").run(); } },
  { what: 'a payment added', changed: true, change: () => { app.db.prepare('INSERT INTO repair_payments (repair_id, amount) VALUES (1, 50)').run(); } },
  { what: 'a setting changed', changed: true, change: () => { app.db.prepare("UPDATE settings SET value = 'مركز صيانة جديد' WHERE key = 'shop_name'").run(); } },
  { what: 'the activity log written', changed: false, change: () => { app.db.prepare("INSERT INTO activity_log (actor_name, action, method, path) VALUES ('أحمد', 'عرض', 'GET', '/repairs')").run(); } },
  { what: 'the last login stamped', changed: false, change: () => { app.db.prepare("UPDATE settings SET value = '2026-12-24T21:30:00.000Z' WHERE key = 'last_manager_login_at'").run(); } },
];
let last = await verdict();
for (const c of cases) {
  c.change();
  const now = await verdict();
  assert.equal(now !== last, c.changed, `${c.what} must ${c.changed ? '' : 'NOT '}count as the shop's data changing`);
  // the old walk must agree on every one of them: this is the gate that decides whether a copy happens at all
  assert.equal(await referenceSignature(app.db), now, `${c.what}: the old and new walks agree`);
  last = now;
  t(`${c.what} → ${c.changed ? 'a copy is due' : 'still no copy needed'}`);
}
assert.equal(await verdict(), last, 'an unchanged shop stays unchanged');

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// 5. The first automatic cloud check starts from the window, and never earlier than a minute in.
// ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
assert.equal(FIRST_CHECK_MS, 60_000, 'a minute in is the floor');
const cloudState = path.join(dir, 'cloud-backup.json');
const cloud = new CloudBackupService(app.db, {
  dbPath, key, stateFile: cloudState,
  seal: { available: () => true, enc: (p) => p, dec: (x) => x },
  drive: { list: async () => [], upload: async () => undefined, remove: async () => undefined } as never,
  firstCheckMs: 150,
});
let ticks = 0;
(cloud as unknown as { tick: () => Promise<void> }).tick = async () => { ticks++; };
cloud.start();
await sleep(400);
assert.equal(ticks, 0, 'nothing runs on a blind timer at launch any more');
const waited = cloud.windowReady();
assert.ok(waited <= 150, `the check is armed for the rest of the floor (${waited} ms)`);
assert.equal(cloud.windowReady(), 0, 'a second window or a reload does not arm a second first check');
await sleep(waited + 120);
assert.equal(ticks, 1, 'and it runs once the window has loaded');
cloud.stop();
const defaultFloor = new CloudBackupService(app.db, { dbPath, key, stateFile: path.join(dir, 'cloud2.json'),
  seal: { available: () => true, enc: (p) => p, dec: (x) => x }, drive: {} as never });
defaultFloor.start();
const defaultWait = defaultFloor.windowReady();
defaultFloor.stop();
assert.ok(defaultWait > 59_000, `by default it waits a minute from start, not ten seconds (${defaultWait} ms)`);
t('the first cloud check is armed by the window and waits a minute, not ten seconds');

app.close(); fs.rmSync(dir, { recursive: true, force: true });
console.log(`\nALL OK (${n})`); process.exit(0);
