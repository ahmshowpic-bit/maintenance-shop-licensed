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
import { cloudError, type CloudDrive, type CloudFile } from '../backend/src/modules/settings/cloudDrive';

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
const stored: CloudFile[] = [];
const phases: string[] = [];          // what the card would have drawn during the upload
let svc: CloudBackupService;

const drive: CloudDrive = {
  authorize: async () => 'REFRESH-TOKEN',
  upload: async (_refresh, name, filePath, _props, onProgress) => {
    uploads.push(name); stored.push({ id: 'f' + uploads.length, name, createdTime: new Date(clock).toISOString(), size: fs.statSync(filePath).size, appProperties: _props });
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
  list: async () => [...stored],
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
const waitState = async (pred: () => boolean) => { for (let i = 0; i < 100 && !pred(); i++) await sleep(30); };

// ---- a backup the owner started (connect = first backup) reports success and shows a moving bar
svc.connect('1234');
assert.equal(svc.status().progress, null, 'no progress before the backup starts');
await waitState(() => svc.status().state === 'connected' && uploads.length === 1 && !svc.status().busy);
assert.deepEqual(phases, ['start:0', 'uploading:25', 'uploading:99'], 'the bar goes 0 -> real bytes -> just under 100');
assert.equal(notices.length, 1); assert.equal(notices[0]!.kind, 'success'); assert.match(notices[0]!.message, /تم رفع نسخة احتياطية إلى Google Drive/); assert.match(notices[0]!.message, /ك\.ب/);
t('manual backup: progress 0 -> 25 -> 99 and one success notification');

await waitState(() => !svc.status().busy);
assert.equal(svc.status().progress, null); t('progress is cleared when the backup ends');

// ---- the daily automatic backup stays quiet when it works
clock = new Date(2026, 10, 2, 3, 0, 0); await svc.tick();
assert.equal(uploads.length, 1, 'nothing changed: nothing uploaded'); assert.equal(notices.length, 1);
app.db.prepare(`INSERT INTO categories (name, is_screen, is_system) VALUES ('prog-test', 0, 0)`).run();
clock = new Date(2026, 10, 3, 3, 0, 0); await svc.tick();
assert.equal(uploads.length, 2); assert.equal(notices.length, 1); assert.equal(failures.length, 0);
t('automatic success uploads without a notification');

// ---- a first automatic network failure is retried quietly; a repeated one keeps its once-a-day notice
failUpload = true;
app.db.prepare(`INSERT INTO categories (name, is_screen, is_system) VALUES ('prog-test-2', 0, 0)`).run();
clock = new Date(2026, 10, 4, 3, 0, 0); await svc.tick();
assert.equal(failures.length, 0); assert.equal(notices.length, 1); assert.equal(svc.status().lastError, null);
t('first automatic network failure: quiet retry, no stale error or notice');
clock = new Date(2026, 10, 4, 3, 3, 0); await svc.tick();
assert.equal(failures.length, 1); assert.equal(notices.length, 1);
assert.match(svc.status().lastError!.message, /تعذّر الاتصال بـ Google/); assert.doesNotMatch(svc.status().lastError!.message, /network|ENOTFOUND/);
t('repeated automatic failure: the once-a-day failure notice, no manual notification');

// ---- a manual failure tells the owner right away, with the real reason
const before = notices.length;
await assert.rejects(svc.runNow(true, true), (e: { code: string }) => e.code === 'network');
assert.equal(notices.length, before + 1);
assert.equal(notices[notices.length - 1]!.kind, 'failure');
assert.match(notices[notices.length - 1]!.message, /تعذّر رفع النسخة الاحتياطية إلى Google Drive: تعذّر الاتصال بـ Google/);
t('manual failure: one failure notification with the reason');

// ---- a manual backup that works again reports success (the owner pressed the button)
failUpload = false; clock = new Date(2026, 10, 5, 3, 0, 0);
await svc.runNow(true, true);
assert.equal(notices[notices.length - 1]!.kind, 'success');
assert.equal(svc.status().progress, null);
t('manual success after a failure: success notification, bar cleared');

app.close();
console.log(`\nALL OK (${n})`);
