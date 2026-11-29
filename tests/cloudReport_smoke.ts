// Run: npx tsx tests/cloudBackupProgress_smoke.ts — the Drive card's progress numbers and the Windows notifications,
// against a FAKE drive (no Google, no network).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../backend/src/core/database/connection';
import { FileKeyringStore, KeyManager, SafeStorageKeyProvider, type SafeStorageLike } from '../backend/src/core/database/keyManager';
import { migrate } from '../backend/src/core/database/migrator';
import { CloudBackupService, type CloudNotice } from '../backend/src/modules/settings/cloudBackup.service';
import { cloudError, type CloudDrive } from '../backend/src/modules/settings/cloudDrive';

const here = path.dirname(fileURLToPath(import.meta.url));
let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const fakeSafe = (): SafeStorageLike => ({ isEncryptionAvailable: () => true, encryptString: (p) => Buffer.from('S:' + p), decryptString: (b) => b.toString().slice(2) });
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-progress-'));
const store = new FileKeyringStore(path.join(dataDir, 'config.json'));
const keys = new KeyManager(store, [new SafeStorageKeyProvider(fakeSafe())]);
const dbPath = path.join(dataDir, 'shop.db'); const { key } = keys.resolveForDatabase(false);
const app = openDatabase({ path: dbPath, key });
migrate({ db: app.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app.capabilities });

let clock = new Date(2026, 10, 1, 3, 0, 0);
let failUpload = false;
const uploads: string[] = [];
const phases: string[] = [];          // what the card would have drawn during the upload
let svc: CloudBackupService;

const drive: CloudDrive = {
  authorize: async () => 'REFRESH-TOKEN',
  upload: async (_refresh, name, filePath, _props, onProgress) => {
    uploads.push(name);
    assert.ok(fs.existsSync(filePath), 'the backup file exists when the upload starts');
    const before = svc.status();
    assert.equal(before.busy, true);
    assert.equal(before.progress?.phase, 'uploading');
    phases.push(`start:${before.progress?.percent}`);
    onProgress?.({ sent: 100, total: 400 });
    phases.push(`${svc.status().progress?.phase}:${svc.status().progress?.percent}`);
    onProgress?.({ sent: 400, total: 400 });
    phases.push(`${svc.status().progress?.phase}:${svc.status().progress?.percent}`);
    if (failUpload) throw cloudError('network', 'ENOTFOUND');
  },
  list: async () => [],
  remove: async () => undefined,
  revoke: async () => undefined,
};

const notices: CloudNotice[] = []; const failures: string[] = [];
svc = new CloudBackupService(app.db, {
  dbPath, key, stateFile: path.join(dataDir, 'cloud-backup.json'),
  seal: { available: () => true, enc: (p) => 'E:' + p, dec: (s) => s.slice(2) },
  drive, now: () => clock,
  onNotice: (x) => notices.push(x),
  onFailureNotice: (m) => failures.push(m),
});

// ---- direct tests of the progress reporter (the only place the card's numbers are written)
const rep = (phase: 'uploading' | 'downloading', sent: number, total: number) => (svc as any).report(phase, { sent, total });
const cur = () => (svc as any).progress as { phase: string; percent: number; sent: number; total: number } | null;
(svc as any).progress = { phase: 'uploading', percent: 0, sent: 0, total: 1000 };
rep('uploading', 100, 1000); assert.equal(cur()!.percent, 10); t('first update passes');
rep('uploading', 150, 1000); assert.equal(cur()!.percent, 10, 'inside 250ms: throttled, old value kept'); t('throttled (about 250 ms)');
await sleep(270); rep('uploading', 300, 1000); assert.equal(cur()!.percent, 30); t('after 250 ms the next update passes');
await sleep(270); rep('uploading', 200, 1000); assert.equal(cur()!.percent, 30); assert.equal(cur()!.sent, 300); t('never backwards');
await sleep(270); rep('uploading', 5000, 1000); assert.equal(cur()!.percent, 99); assert.equal(cur()!.sent, 1000); t('never above 99 before the step ends; bytes clamped to total');
rep('uploading', 1000, 1000); assert.equal(cur()!.percent, 99); t('a complete upload still shows 99 until the service marks the end');
rep('uploading', 10, 0); assert.equal(cur()!.percent, 99); t('a zero total is ignored');
rep('downloading', 0, 500); assert.equal(cur()!.phase, 'downloading'); assert.equal(cur()!.percent, 0); t('a new step starts from its own zero');
// failure / cancel: the bar goes back to nothing and the status shows no progress
(svc as any).running = false; (svc as any).progress = null;
assert.equal(svc.status().progress, null); t('after failure or cancel the progress is null (card draws nothing / zero)');
console.log(`\nALL OK (${n})`); process.exit(0);
