// Run: npx tsx tests/cloudBackup_smoke.ts — Drive backup logic with a fake Drive, on a real encrypted DB (no network, no browser)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../backend/src/app';
import { buildContainer } from '../backend/src/container';
import { SettingsRepository } from '../backend/src/core/database/coreRepositories';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { sessionTokenGuard } from '../backend/src/core/middleware/auth';
import { licenseGuard } from '../backend/src/core/middleware/licenseGuard';
import { readBackupHeader, unwrapKey } from '../backend/src/modules/settings/backupFormat';
import {
  APP_PROPS, AuthRevokedError, CloudBackupService, DAY_MS, cloudFileName, selectForDeletion, validPassphrase,
  type DriveFile, type DrivePort,
} from '../backend/src/modules/settings/cloudBackup.service';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-cloud-'));
const key = crypto.randomBytes(32);
const dbPath = path.join(tmp, 'shop.db');
const d = openDatabase({ path: dbPath, key });
migrate({ db: d.db, dir: path.join(path.dirname(fileURLToPath(import.meta.url)), '../backend/src/migrations'), capabilities: d.capabilities });
const settings = new SettingsRepository(d.db);

class FakeDrive implements DrivePort {
  configured = true; connected = false; files: DriveFile[] = []; uploads: Buffer[] = []; failNext: Error | null = null; revoked = false;
  isConnected() { return this.connected; }
  async connect() { this.connected = true; }
  async disconnect() { this.connected = false; this.revoked = true; }
  async list() { return this.files; }
  async upload(name: string, file: string, props: Record<string, string>) {
    if (this.failNext) { const e = this.failNext; this.failNext = null; throw e; }
    this.uploads.push(fs.readFileSync(file));
    const f = { id: `id${this.files.length + 1}-${name}`, name, appProperties: props }; this.files.push(f); return f;
  }
  async remove(id: string) { this.files = this.files.filter((f) => f.id !== id); }
}
let pin: string | undefined; let clock = Date.parse('2026-12-01T10:00:00Z'); const notices: string[] = [];
const drive = new FakeDrive();
const svc = new CloudBackupService({
  db: d.db, settings, drive, dbPath, key, tmpDir: tmp, now: () => clock, notify: (m) => notices.push(m),
  secrets: { get: () => pin, set: (_k, v) => { pin = v; }, clear: () => { pin = undefined; } },
});
const min = (n: number) => { clock += n * 60_000; };
const file = (iso: string, platform = 'pc', id = iso): DriveFile => ({ id, name: cloudFileName(new Date(iso)), appProperties: { app: 'fixmanager', platform, format: 'msbak-v1' } });

(async () => {
  // naming + passphrase rules
  assert.equal(cloudFileName(new Date('2026-12-01T03:04:05Z')), 'pc-backup-2026-12-01T03-04-05.msbak');
  assert.ok(validPassphrase('1234') && validPassphrase('longer-passphrase') && !validPassphrase('12') && !validPassphrase('abc1234') && !validPassphrase(1234));

  // retention: pure rules
  const now = Date.parse('2026-12-31T12:00:00Z');
  const files: DriveFile[] = [];
  for (let i = 0; i < 60; i++) { files.push(file(new Date(now - i * DAY_MS).toISOString().slice(0, 19) + 'Z')); files.push(file(new Date(now - i * DAY_MS - 3600_000).toISOString().slice(0, 19) + 'Z')); }
  const android = file('2026-12-30T01:00:00Z', 'android', 'android-1');
  const gone = new Set(selectForDeletion([...files, android], now));
  assert.ok(!gone.has('android-1'), 'other platforms are never deleted');
  const keptPc = files.filter((f) => !gone.has(f.id));
  assert.ok(keptPc.length <= 40);
  assert.equal(keptPc.filter((f) => (now - Date.parse(f.name.slice(10, 20) + 'T' + f.name.slice(21, 29).replace(/-/g, ':') + 'Z')) < 7 * DAY_MS).length, 7, 'one per day for 7 days');
  assert.equal(keptPc.length, 7 + 4, 'plus one per week for 4 earlier weeks; older is deleted');
  assert.equal(selectForDeletion([file('2026-12-30T01:00:00Z', 'android')], now).length, 0);

  // not connected -> nothing happens
  svc.markDirty(); await svc.tick(); assert.equal(drive.uploads.length, 0);
  await assert.rejects(() => svc.connect(), /مطلوب/);                                // first link needs a passphrase
  await assert.rejects(() => svc.connect('12'), /الرمز/);
  await svc.connect('4321'); await new Promise((r) => setTimeout(r, 400));           // connect() starts the first backup
  assert.equal(drive.uploads.length, 1);
  assert.equal(svc.status().state, 'connected'); assert.equal(svc.status().changesPending, false);
  assert.deepEqual(drive.files[0]!.appProperties, { ...APP_PROPS });
  // the uploaded file is a normal v1 .msbak: right password opens it, wrong one does not
  fs.writeFileSync(path.join(tmp, 'x.msbak'), drive.uploads[0]!);
  const hdr = readBackupHeader(path.join(tmp, 'x.msbak')).header;
  assert.equal(hdr.v, 1); assert.ok(unwrapKey(hdr, '4321').equals(key)); assert.throws(() => unwrapKey(hdr, '0000'));
  assert.equal(fs.readdirSync(tmp).filter((f) => f.startsWith('pc-backup')).length, 0, 'temp copy removed');

  // daily + only if changed
  min(60); svc.markDirty(); await svc.tick(); assert.equal(drive.uploads.length, 1, 'not before 24 h');
  min(24 * 60); await svc.tick(); assert.equal(drive.uploads.length, 2, 'changed + a day later');
  min(24 * 60); await svc.tick(); assert.equal(drive.uploads.length, 2, 'no changes -> no backup');

  // failure: retry 15, 30, 60; one notice a day
  svc.markDirty(); drive.failNext = new Error('offline'); await svc.tick();
  assert.equal(drive.uploads.length, 2); assert.equal(notices.length, 1);
  assert.equal(Date.parse(svc.status().nextAttemptAt!) - clock, 15 * 60_000);
  min(5); await svc.tick(); assert.equal(drive.uploads.length, 2, 'waits out the delay');
  min(10); drive.failNext = new Error('offline'); await svc.tick();
  assert.equal(Date.parse(svc.status().nextAttemptAt!) - clock, 30 * 60_000); assert.equal(notices.length, 1, 'still one notice that day');
  min(30); drive.failNext = new Error('offline'); await svc.tick();
  assert.equal(Date.parse(svc.status().nextAttemptAt!) - clock, 60 * 60_000);
  min(60); await svc.tick(); assert.equal(drive.uploads.length, 3, 'recovers'); assert.equal(svc.status().lastError, null);
  min(24 * 60); svc.markDirty(); drive.failNext = new Error('offline'); await svc.tick(); assert.equal(notices.length, 2, 'next day, a new notice');

  // revoked authorisation: needs_reauth, link NOT dropped, passphrase kept, re-consent without disconnect
  min(24 * 60); drive.failNext = new AuthRevokedError(); svc.markDirty(); await svc.run();
  assert.equal(svc.status().state, 'needs_reauth'); assert.equal(pin, '4321'); assert.equal(drive.revoked, false);
  await svc.tick(); // no attempts while waiting for consent
  const n = drive.uploads.length; min(24 * 60); await svc.tick(); assert.equal(drive.uploads.length, n);
  await svc.connect(); await new Promise((r) => setTimeout(r, 400));
  assert.equal(svc.status().state, 'connected'); assert.ok(drive.uploads.length > n);

  // disconnect: revoked at Google, secrets gone, state off
  await svc.disconnect(); assert.equal(drive.revoked, true); assert.equal(pin, undefined); assert.equal(svc.status().state, 'off');

  // routes: reachable only with the session token, status shape, and still allowed when the license is expired (read-only mode)
  const c = buildContainer({ db: d.db, capabilities: d.capabilities, cloud: svc });
  const TOKEN = 'unit-test-token-0123456789abcdef';
  const expired = { status: () => ({ state: 'expired', message: 'x' }) } as any;
  const server = createApp({ routers: c.routers, corsOrigins: [], guards: [sessionTokenGuard(TOKEN), licenseGuard(expired)] }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/settings/cloud-backup`;
  const H = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
  assert.equal((await fetch(base)).status, 401);
  const st = (await (await fetch(base, { headers: H })).json()) as any;
  assert.equal(st.success, true); assert.equal(st.data.state, 'off'); assert.equal(st.data.available, true);
  assert.equal((await fetch(`${base}/connect`, { method: 'POST', headers: H, body: JSON.stringify({ passphrase: '1111' }) })).status, 200);
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await fetch(`${base}/run`, { method: 'POST', headers: H })).status, 200);
  assert.equal((await fetch(`${base}/connect`, { method: 'DELETE', headers: H })).status, 200);
  assert.equal((await fetch(`${base}/connect`, { method: 'POST', headers: H, body: JSON.stringify({ passphrase: 'x' }) })).status, 422);
  server.close(); d.close(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log('cloudBackup_smoke: ALL OK');
})().catch((e) => { console.error(e); process.exit(1); });
