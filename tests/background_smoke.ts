// Run: npx tsx tests/background_smoke.ts — the Windows copy survives the window closing, a process kill and a restart:
// a closed window keeps the program alive until the copy ends, a half-written copy is never mistaken for a backup, an
// interrupted upload is finished by the next launch, and a failure a retry cannot change stops instead of repeating.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { BackupService } from '../backend/src/modules/settings/backup.service';
import { readBackupHeader, sweepBackupParts, writeBackupV3 } from '../backend/src/modules/settings/backupFormat';
import { CloudBackupService, isPermanentFailure, STOPPED_RETRY_MS } from '../backend/src/modules/settings/cloudBackup.service';
import { cloudError, type CloudDrive, type CloudFile } from '../backend/src/modules/settings/cloudDrive';
import { closeNotice, keepAliveExpired, KEEPALIVE_MAX_MS, shouldFinishWorkFirst, trayLabel } from '../electron/backgroundMode';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bg-'));
const migrationsDir = path.join(root, 'backend/src/migrations');

/* ---------- 1. a closed window: wait for the copy, then quit; with nothing running, close as before ---------- */
assert.equal(shouldFinishWorkFirst({ busy: true, quitting: false }), true, 'a running copy is not killed by closing the window');
assert.equal(shouldFinishWorkFirst({ busy: false, quitting: false }), false, 'closing with nothing running still closes the program');
assert.equal(shouldFinishWorkFirst({ busy: true, quitting: true }), false, 'an explicit quit is never deferred');
t('close waits only for a running copy');
assert.match(trayLabel({ phase: 'uploading', percent: 42, sent: 42, total: 100 }), /42%/, 'the tray shows the same percentage as the card');
assert.match(trayLabel({ phase: 'packing', percent: 0, sent: 0, total: 0 }), /تجهيز/, 'and the same stage');
t('the tray says what the copy is doing');
assert.equal(keepAliveExpired(0, KEEPALIVE_MAX_MS - 1), false);
assert.equal(keepAliveExpired(0, KEEPALIVE_MAX_MS + 1), true, 'a copy stuck forever may not keep the program alive forever');
assert.ok(closeNotice().length > 10);
t('the keep-alive is bounded');

/* ---------- 2. a half-written copy is never mistaken for a backup ---------- */
const backupsDir = path.join(tmp, 'backups');
fs.mkdirSync(backupsDir, { recursive: true });
// a part left by a run that was killed: it carries a backup's name plus .part
const killedName = 'backup-2026-12-24T10-00-00.msbak.part';
fs.writeFileSync(path.join(backupsDir, killedName), Buffer.from('half a copy'));
const stubDb = { prepare: () => ({ get: () => undefined, all: () => [] }), pragma: () => [] } as never;
const local = new BackupService(stubDb, { dbPath: path.join(tmp, 'shop.db'), dir: backupsDir, key: Buffer.alloc(32, 7) }, { set: () => undefined } as never);
assert.deepEqual(local.list(), [], 'a .part is not a backup and never appears in the list');
assert.throws(() => local.filePath(killedName), /النسخة غير موجودة/, 'and it cannot be opened or restored as one');
t('a .part is invisible to the list and to restore');
// fresh parts are kept (a copy may be writing them right now); old ones are swept; a real copy is never touched
const freshPart = path.join(backupsDir, 'fresh.msbak.part');
fs.writeFileSync(freshPart, 'x');
const real = path.join(backupsDir, 'backup-2026-12-24T11-00-00.msbak');
fs.writeFileSync(real, 'x');
const old = Date.now() - 2 * 3_600_000;
fs.utimesSync(path.join(backupsDir, killedName), old / 1000, old / 1000);
assert.equal(sweepBackupParts(backupsDir), 1, 'only the stale part is removed');
assert.ok(fs.existsSync(freshPart) && fs.existsSync(real), 'a part being written and a real copy are left alone');
fs.rmSync(freshPart);
t('stale parts are swept, live ones are not');

/* ---------- 3. a copy killed mid-pack leaves no file wearing a backup name ---------- */
const dbPath = path.join(tmp, 'data', 'shop.db');
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const key = Buffer.alloc(32, 3);
const app = openDatabase({ path: dbPath, key });
migrate({ db: app.db, dir: migrationsDir, capabilities: app.capabilities });
const staging = path.join(tmp, 'state', 'cloud-staging');
fs.mkdirSync(staging, { recursive: true });
// a copy whose write was cut short: exactly what a kill during writeBackupV3 leaves behind
fs.writeFileSync(path.join(staging, 'pc-backup-2026-12-24T09-00-00.msbak.part'), Buffer.from('MSBAK001'));
assert.equal(fs.readdirSync(staging).filter((f) => f.endsWith('.msbak')).length, 0, 'a killed copy is a .part, never a .msbak');
const packed = path.join(staging, 'pc-backup-2026-12-24T12-00-00.msbak');
writeBackupV3({ dbPath, outPath: packed, key, password: '1234', now: new Date('2026-12-24T12:00:00Z'), slim: (p) => undefined });
const hdr = readBackupHeader(packed).header;
assert.equal(fs.statSync(packed).size, 12 + Buffer.byteLength(JSON.stringify(hdr)) + hdr.dbBytes, 'the finished copy is exactly the bytes its header describes');
assert.equal(fs.readdirSync(staging).filter((f) => f.endsWith('.part') || f.endsWith('.tmp')).length, 1, 'the write leaves nothing behind but the earlier kill');
fs.rmSync(packed);
t('a finished copy is verified before it gets the real name');

/* ---------- a fake Drive: records what was uploaded, and can fail on demand ---------- */
interface Upload { name: string; bytes: number }
function fakeDrive(dir: string): CloudDrive & { uploads: Upload[]; failNext: string | null; listCalls: number } {
  const store = path.join(dir, 'drive');
  fs.mkdirSync(store, { recursive: true });
  const d = {
    uploads: [] as Upload[], failNext: null as string | null, listCalls: 0,
    authorize: async () => 'refresh-token',
    async upload(_r: string, name: string, filePath: string, _p: Record<string, string>, onProgress?: (p: { sent: number; total: number }) => void): Promise<void> {
      const size = fs.statSync(filePath).size;
      d.uploads.push({ name, bytes: size });
      if (d.failNext) { const code = d.failNext; d.failNext = null; throw cloudError(code); }
      fs.copyFileSync(filePath, path.join(store, name));
      onProgress?.({ sent: size, total: size });
    },
    async list(): Promise<CloudFile[]> {
      d.listCalls += 1;
      return fs.readdirSync(store).map((name) => ({
        id: name, name, createdTime: new Date().toISOString(), size: fs.statSync(path.join(store, name)).size,
        appProperties: { app: 'fixmanager', platform: 'pc', format: 'msbak-v3' },
      }));
    },
    async remove(_r: string, id: string): Promise<void> { fs.rmSync(path.join(store, id), { force: true }); },
    async revoke(): Promise<void> { /* nothing to revoke in the fake */ },
    async download(_r: string, id: string, dest: string, range?: { start: number; end: number }): Promise<void> {
      const all = fs.readFileSync(path.join(store, id));
      fs.writeFileSync(dest, range ? all.subarray(range.start, Math.min(range.end + 1, all.length)) : all);
    },
  };
  return d as unknown as CloudDrive & { uploads: Upload[]; failNext: string | null; listCalls: number };
}

/** A service on this shop, linked and with a code, exactly as the program leaves it after a first backup. */
function service(dir: string, drive: CloudDrive, log?: string[]): CloudBackupService {
  const stateFile = path.join(dir, 'cloud-backup.json');
  const seal = { available: () => true, enc: (s: string) => Buffer.from(s).toString('base64'), dec: (s: string) => Buffer.from(s, 'base64').toString() };
  if (!fs.existsSync(stateFile)) fs.writeFileSync(stateFile, JSON.stringify({ refreshTokenEnc: seal.enc('refresh-token'), passwordEnc: seal.enc('1234') }));
  return new CloudBackupService(app.db, {
    dbPath, key, stateFile, seal, drive,
    log: (level, message, extra) => { log?.push(`${level} ${message} ${JSON.stringify(extra ?? {})}`); },
  });
}
const stateOf = (dir: string): Record<string, unknown> => JSON.parse(fs.readFileSync(path.join(dir, 'cloud-backup.json'), 'utf8')) as Record<string, unknown>;

/* ---------- 4. the upload is interrupted; the NEXT launch finishes the same copy ---------- */
const runA = path.join(tmp, 'run-a');
const driveA = fakeDrive(runA);
const svcA = service(runA, driveA);
driveA.failNext = 'upload_timeout';
await svcA.runNow(true, true).catch(() => undefined);
const afterA = stateOf(runA);
assert.ok(afterA.pending, 'the packed copy is kept, not thrown away, when the upload is interrupted');
const stagedName = (afterA.pending as { name: string }).name;
assert.ok(fs.existsSync(path.join(runA, 'cloud-staging', stagedName)), 'and its bytes are still on disk');
assert.ok(afterA.nextAttemptAt, 'a timeout is worth retrying and keeps its marker');
assert.equal(afterA.stopped ?? null, null, 'a timeout is not a reason to stop');
t('an interrupted upload keeps the copy and a retry marker');
// the program is closed and opened again: a fresh service on the same folder
const driveA2 = fakeDrive(runA);
const svcA2 = service(runA, driveA2);
await svcA2.tick();
assert.equal(driveA2.uploads.length, 1, 'the next launch uploads without being asked');
assert.equal(driveA2.uploads[0]!.name, stagedName, 'and it uploads the copy that was already packed, not a new one');
assert.equal(driveA2.uploads[0]!.bytes, (afterA.pending as { bytes: number }).bytes, 'with the same bytes');
assert.equal(stateOf(runA).pending ?? null, null, 'the owed upload is settled');
t('the next launch finishes the copy an earlier run packed');

/* ---------- 5. a failure a retry cannot change stops the automatic copy ---------- */
for (const code of ['insufficient_scope', 'db_check_failed', 'no_secret', 'invalid_client']) assert.ok(isPermanentFailure(code), `${code} is not worth retrying`);
// a person fixes these on Google's side, so another attempt is worth keeping (the retry succeeds once he does)
for (const code of ['api_disabled', 'quota']) assert.ok(!isPermanentFailure(code), `${code} is fixed by a person, not by a new build`);
for (const code of ['network', 'net_timeout', 'upload_timeout', 'session_lost', 'verify_size']) assert.ok(!isPermanentFailure(code), `${code} is worth retrying`);
const runB = path.join(tmp, 'run-b');
const driveB = fakeDrive(runB);
const svcB = service(runB, driveB);
driveB.failNext = 'insufficient_scope';
await svcB.runNow(false).catch(() => undefined);
const afterB = stateOf(runB);
assert.equal((afterB.stopped as { code: string } | undefined)?.code, 'insufficient_scope', 'the stop is recorded with its reason');
assert.equal(afterB.nextAttemptAt ?? null, null, 'and no retry marker is left behind');
const statusB = svcB.status();
assert.equal(statusB.stopped?.code, 'insufficient_scope', 'the card is told, so the screen can say why');
const uploadsBefore = driveB.uploads.length;
await svcB.tick();
assert.equal(driveB.uploads.length, uploadsBefore, 'the next automatic check does not repeat a failure it cannot fix');
t('a permanent failure stops the automatic copy instead of repeating it every hour');
// a day later one quiet probe is allowed: the state heals by itself when the cause is gone (space freed, app updated)
fs.writeFileSync(path.join(runB, 'cloud-backup.json'), JSON.stringify({ ...afterB, stopped: { code: 'insufficient_scope', message: 'x', at: new Date(Date.now() - STOPPED_RETRY_MS - 1000).toISOString() } }));
await svcB.tick();
assert.equal(driveB.uploads.length, uploadsBefore + 1, 'after a day it tries once more, quietly');
t('a stopped copy probes once a day and heals by itself');

/* ---------- 6. the real uploader, killed in its own process, resumes in the next one ---------- */
const files = path.join(tmp, 'uploads');
fs.mkdirSync(files, { recursive: true });
const big = path.join(files, 'pc-backup.msbak');
fs.writeFileSync(big, Buffer.concat([Buffer.alloc(3 * 1024 * 1024 + 512 * 1024, 9)]));
const sessionFile = `${big}.session`;
const chunkRanges: string[] = [];
let stored = Buffer.alloc(0);
let probes = 0;
const fake = http.createServer((req, res) => {
  const bufs: Buffer[] = []; req.on('data', (c: Buffer) => bufs.push(c));
  req.on('end', () => {
    const body = Buffer.concat(bufs); const u = new URL(req.url ?? '/', 'http://x');
    const j = (c: number, o: unknown) => res.writeHead(c, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (u.pathname === '/token') return j(200, { access_token: 'AT', expires_in: 3600 });
    if (u.pathname === '/upload/files') return res.writeHead(200, { location: `http://127.0.0.1:${port}/session/1` }).end();
    if (u.pathname === '/session/1') {
      const range = String(req.headers['content-range'] ?? '');
      if (/^bytes \*\/\d+$/.test(range)) {
        probes += 1;
        if (stored.length === Number(range.split('/')[1])) return j(200, { id: 'f1' });
        return res.writeHead(308, stored.length ? { range: `bytes=0-${stored.length - 1}` } : {}).end();
      }
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
      if (!m) return j(400, {});
      const [s, e, total] = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (s !== stored.length) return j(400, { error: 'offset' });
      chunkRanges.push(range);
      stored = Buffer.concat([stored, body]);
      // slow enough that the test can kill the process between chunks
      setTimeout(() => {
        if (e + 1 < total) res.writeHead(308, { range: `bytes=0-${stored.length - 1}` }).end();
        else j(200, { id: 'f1' });
      }, 250);
      return undefined;
    }
    return j(404, {});
  });
});
await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
const port = (fake.address() as AddressInfo).port;
const base = `http://127.0.0.1:${port}`;
const childArgs = [path.join(here, 'harness/gdrive-child.ts'), base + '/token', base + '/upload', base + '/drive/v3', big, sessionFile, 'refresh-token', 'pc-backup.msbak'];

/** Runs the uploader in its own process and kills it once Drive holds `killAfterChunks` chunks. */
function runChild(killAfterChunks: number | null): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), ...childArgs], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const onData = (c: Buffer): void => {
      out += c.toString();
      if (killAfterChunks !== null && chunkRanges.length >= killAfterChunks) { child.kill('SIGKILL'); }
    };
    child.stdout.on('data', onData); child.stderr.on('data', (c: Buffer) => { out += c.toString(); });
    child.on('exit', (code) => resolve({ code, out }));
  });
}
const first = await runChild(1);
assert.notEqual(first.code, 0, 'the first process was killed before it finished');
assert.ok(chunkRanges.length >= 1, 'Drive had received a chunk when it died');
assert.ok(fs.existsSync(sessionFile), 'the Drive session is on disk, so the bytes already sent are not sent again');
assert.ok(stored.length > 0 && stored.length < fs.statSync(big).size, 'Drive held part of the file, not all of it, when the process died');
const second = await runChild(null);
assert.equal(second.code, 0, `the next process finished the upload (${second.out.slice(-200)})`);
assert.ok(probes > 0, 'it asked Google what was already there before sending');
assert.ok(second.out.includes('DONE'), 'and finished the same upload');
assert.ok(stored.equals(fs.readFileSync(big)), 'the file on Drive is the whole copy, byte for byte');
assert.equal(fs.existsSync(sessionFile), false, 'a finished upload leaves no session behind');
t('a killed uploader resumes in the next process from the byte Drive held');
fake.close();

/* ---------- 7. a restart mid-copy: the packed copy is adopted, not packed again ---------- */
const runC = path.join(tmp, 'run-c');
const stagingC = path.join(runC, 'cloud-staging');
fs.mkdirSync(stagingC, { recursive: true });
const adopted = path.join(stagingC, 'pc-backup-2026-12-24T08-00-00.msbak');
writeBackupV3({ dbPath, outPath: adopted, key, password: '1234', now: new Date('2026-12-24T08:00:00Z'), slim: (p) => undefined });
// the state file has no pending record: the program died between the finished file and the bookkeeping line
app.db.prepare("DELETE FROM settings WHERE key LIKE 'backup_%'").run();   // a shop that has not made today's copy yet
const driveC = fakeDrive(runC);
const svcC = service(runC, driveC);
await svcC.tick();
assert.equal(driveC.uploads.length, 1, 'the copy found on disk is uploaded');
assert.equal(driveC.uploads[0]!.name, 'pc-backup-2026-12-24T08-00-00.msbak', 'without packing the same shop a second time');
t('a copy packed just before a restart is adopted on the next launch');

app.close();
console.log(`\n${n} checks green`);
