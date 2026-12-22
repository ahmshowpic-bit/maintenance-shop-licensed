// Run: npx tsx tests/backupWorker_smoke.ts — the copy is packed on its own thread, so the thread that serves the screens
// keeps answering while it runs. Against a local database, no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../backend/src/core/database/connection';
import { FileKeyringStore, KeyManager, SafeStorageKeyProvider, type SafeStorageLike } from '../backend/src/core/database/keyManager';
import { migrate } from '../backend/src/core/database/migrator';
import { writeBackup, readBackupHeader, extractBackup } from '../backend/src/modules/settings/backupFormat';
import { packBackupOffThread } from '../electron/backupPack';

const here = path.dirname(fileURLToPath(import.meta.url));
let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const fakeSafe = (): SafeStorageLike => ({ isEncryptionAvailable: () => true, encryptString: (p) => Buffer.from('S:' + p), decryptString: (b) => b.toString().slice(2) });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-worker-'));
const keys = new KeyManager(new FileKeyringStore(path.join(dir, 'config.json')), [new SafeStorageKeyProvider(fakeSafe())]);
const dbPath = path.join(dir, 'shop.db'); const { key } = keys.resolveForDatabase(false);
const app = openDatabase({ path: dbPath, key });
migrate({ db: app.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app.capabilities });
// a shop-sized database: the point is that packing it is slow enough to matter
app.db.pragma('foreign_keys = OFF');
app.db.transaction(() => {
  const ins = app.db.prepare('INSERT INTO sync_row (tbl, local_id, snapshot, peer, peer_seq, peer_instance) VALUES (?,?,?,?,?,?)');
  const snap = JSON.stringify({ id: 1, device_code: 'DV-0123', status: 'ready', note: 'x'.repeat(300), price: 45000 });
  for (let i = 0; i < 120_000; i++) ins.run('repairs', i + 1, snap, 'peer-1', i, 'inst');
})();
app.db.pragma('wal_checkpoint(TRUNCATE)');
const dbBytes = fs.statSync(dbPath).size;

/** The longest stretch the serving thread went without a turn, measured by a heartbeat that must fire every 5 ms. */
async function longestBlock(work: () => Promise<unknown>): Promise<number> {
  let worst = 0; let last = Date.now();
  const iv = setInterval(() => { const now = Date.now(); worst = Math.max(worst, now - last); last = now; }, 5);
  try { await work(); } finally { clearInterval(iv); }
  return worst;
}

const worker = path.join(here, '../electron/backup-worker.ts');

// ---- the worker packs the copy, and hands back the header the service records
const out = path.join(dir, 'pc-backup-2026-12-21T10-00-00.msbak');
const packed = await packBackupOffThread({ dbPath, outPath: out, key, password: '1234', now: new Date('2026-12-21T10:00:00Z') }, worker, { execArgv: process.execArgv });
assert.equal(packed.bytes, fs.statSync(out).size, 'the reported size is the file on disk');
// A v3 file carries the gzipped plaintext image, so its dbBytes is the ciphertext length, not the database file size:
// the contract is that header + payload is exactly the file, and that the payload opens back into the database.
assert.equal(packed.header.v, 3, 'the worker writes the compressed container');
assert.equal(packed.header.dbBytes + 12 + Buffer.byteLength(JSON.stringify(packed.header)), packed.bytes, 'the header describes the file that was written');
const stagedCopy = path.join(dir, 'unpacked.db');
const back = extractBackup(out, '1234', stagedCopy);
assert.equal(back.key, null, 'a v3 file carries no wrapped key');
assert.equal(fs.statSync(stagedCopy).size, (packed.header as { rawBytes: number }).rawBytes, 'the payload unpacks to the image it describes');
void dbBytes;
const read = readBackupHeader(out);
assert.equal(read.header.dbSha256, packed.header.dbSha256, 'the copy opens with the header the worker returned');
assert.equal(read.header.dbBytes, packed.header.dbBytes);
t(`worker packed ${(packed.bytes / 1048576).toFixed(1)} MB and returned its header`);

// ---- the serving thread keeps answering while it packs
const served = await longestBlock(() => packBackupOffThread({ dbPath, outPath: out + '.2', key, password: '1234', now: new Date() }, worker, { execArgv: process.execArgv }));
// the same work inline IS one blocking slice by definition: its own duration is how long a screen would have waited
const inlineStart = Date.now();
const check = app.db.pragma('quick_check') as Array<Record<string, string>>;
assert.ok(check.every((r) => Object.values(r)[0] === 'ok'));
writeBackup({ dbPath, outPath: out + '.3', key, password: '1234' });
const inline = Date.now() - inlineStart;
console.log(`     longest block: worker ${served} ms, inline ${inline} ms (db ${(dbBytes / 1048576).toFixed(1)} MB)`);
assert.ok(served < inline, 'packing on the worker blocks the serving thread far less than packing inline');
assert.ok(served < 120, `the serving thread was never held for long (${served} ms)`);
t('the thread that serves the screens stays free while the copy is packed');

// ---- a damaged database is refused with its own code, and no file is left behind
const broken = path.join(dir, 'broken.db');
fs.writeFileSync(broken, Buffer.concat([fs.readFileSync(dbPath).subarray(0, 8192), Buffer.alloc(8192, 7)]));
const brokenOut = path.join(dir, 'broken.msbak');
await assert.rejects(packBackupOffThread({ dbPath: broken, outPath: brokenOut, key, password: '1234', now: new Date() }, worker, { execArgv: process.execArgv }),
  (e: { code?: string }) => e.code === 'db_check_failed', 'a database that cannot be opened or checked is reported as db_check_failed');
assert.ok(!fs.existsSync(brokenOut), 'nothing is written for a damaged database');
t('a damaged database is refused and leaves no file');

app.close(); fs.rmSync(dir, { recursive: true, force: true });
console.log(`\nALL OK (${n})`); process.exit(0);
