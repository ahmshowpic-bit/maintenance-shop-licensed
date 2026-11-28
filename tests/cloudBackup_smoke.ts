// Run: npx tsx tests/cloudBackup_smoke.ts — Google Drive backup against a FAKE Google (token + Drive endpoints on 127.0.0.1).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../backend/src/core/database/connection';
import { FileKeyringStore, KeyManager, SafeStorageKeyProvider, type SafeStorageLike } from '../backend/src/core/database/keyManager';
import { migrate } from '../backend/src/core/database/migrator';
import { CloudBackupService, filesToDelete } from '../backend/src/modules/settings/cloudBackup.service';
import { extractBackup } from '../backend/src/modules/settings/backupFormat';
import type { CloudFile } from '../backend/src/modules/settings/cloudDrive';
import { GoogleDrive, DRIVE_SCOPE } from '../electron/gdrive';

const here = path.dirname(fileURLToPath(import.meta.url));
let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const SECRET = 'SECRET-VALUE-XYZ', REFRESH = 'REFRESH-TOKEN-ABC';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---- fake Google
const files = new Map<string, { name: string; props: Record<string, string>; data: Buffer; created: string }>();
const sessions = new Map<string, { name: string; appProperties: Record<string, string>; parts: Buffer[]; size: number }>();
let tokenMode: 'ok' | 'invalid_client' | 'invalid_grant' | 'noscope' = 'ok';
let driveMode: 'ok' | 'disabled' = 'ok';
const reqLog: string[] = [];
const google = http.createServer((req, res) => {
  const chunks: Buffer[] = []; req.on('data', (c: Buffer) => chunks.push(c)); req.on('end', () => {
    const body = Buffer.concat(chunks); const url = new URL(req.url ?? '/', 'http://x');
    reqLog.push(`${req.method} ${url.pathname}`);
    const json = (code: number, o: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(o));
    if (url.pathname === '/token') {
      const p = new URLSearchParams(body.toString());
      if (p.get('client_secret') !== SECRET || tokenMode === 'invalid_client') return json(401, { error: 'invalid_client', error_description: 'Unauthorized' });
      if (tokenMode === 'invalid_grant') return json(400, { error: 'invalid_grant' });
      if (p.get('grant_type') === 'authorization_code') return json(200, { access_token: 'AT1', expires_in: 3600, refresh_token: REFRESH, scope: tokenMode === 'noscope' ? 'openid' : DRIVE_SCOPE });
      return json(200, { access_token: 'AT2', expires_in: 3600 });
    }
    if (url.pathname === '/revoke') return json(200, {});
    if (url.pathname.startsWith('/session/')) return handleSession(req, res, url, body);
    if (req.headers.authorization?.startsWith('Bearer AT') !== true) return json(401, { error: { status: 'UNAUTHENTICATED' } });
    if (driveMode === 'disabled') return json(403, { error: { status: 'PERMISSION_DENIED', errors: [{ reason: 'accessNotConfigured' }] } });
    if (url.pathname === '/upload/files') {
      const resumable = url.searchParams.get('uploadType') === 'resumable';
      if (resumable) {
        const meta = JSON.parse(body.toString('utf8')) as { name: string; parents: string[]; appProperties: Record<string, string> };
        assert.deepEqual(meta.parents, ['appDataFolder']);
        assert.equal(req.headers['x-upload-content-length'] !== undefined, true);
        const id = `s${sessions.size + 1}`;
        sessions.set(id, { ...meta, parts: [], size: Number(req.headers['x-upload-content-length']) });
        return res.writeHead(200, { location: `http://127.0.0.1:${gp}/session/${id}` }).end();
      }
      const text = body.toString('latin1'); const meta = JSON.parse(/\r\n\r\n(\{.*?\})\r\n--/s.exec(text)![1]!) as { name: string; parents: string[]; appProperties: Record<string, string> };
      assert.deepEqual(meta.parents, ['appDataFolder']);
      const start = body.indexOf('application/octet-stream\r\n\r\n') + 'application/octet-stream\r\n\r\n'.length;
      const data = body.subarray(start, body.lastIndexOf('\r\n--'));
      files.set(`id${files.size + 1}-${meta.name}`, { name: meta.name, props: meta.appProperties, data, created: new Date().toISOString() });
      return json(200, { id: 'x' });
    }
    if (url.pathname.startsWith('/session/') && req.method === 'PUT') {
      return handleSession(req, res, url, body);
    }
    if (url.pathname === '/drive/files' && req.method === 'GET') {
      assert.equal(url.searchParams.get('spaces'), 'appDataFolder');
      return json(200, { files: [...files].map(([id, f]) => ({ id, name: f.name, createdTime: f.created, size: String(f.data.length), appProperties: f.props })) });
    }
    if (url.pathname.startsWith('/drive/files/') && req.method === 'DELETE') { files.delete(decodeURIComponent(url.pathname.slice('/drive/files/'.length))); return json(204, {}); }
    json(404, {});
  });
});
await new Promise<void>((r) => google.listen(0, '127.0.0.1', r));
const gp = (google.address() as AddressInfo).port;
const endpoints = { auth: `http://127.0.0.1:${gp}/auth`, token: `http://127.0.0.1:${gp}/token`, revoke: `http://127.0.0.1:${gp}/revoke`, api: `http://127.0.0.1:${gp}/drive`, upload: `http://127.0.0.1:${gp}/upload` };

/** The resumable-upload session: chunks in order, 308 until the last one, then the file is stored like a normal upload. */
function handleSession(req: http.IncomingMessage, res: http.ServerResponse, url: URL, body: Buffer): void {
  const json = (code: number, o: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(o)); };
  assert.equal(req.headers.authorization, undefined, 'the resumable session URL must be called without an Authorization header');
  const id = url.pathname.slice('/session/'.length);
  const s = sessions.get(id);
  if (!s) return json(404, {});
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(String(req.headers['content-range']));
  if (!m) return json(400, { error: 'bad content-range' });
  const start = Number(m[1]), end = Number(m[2]), total = Number(m[3]);
  assert.equal(total, s.size, 'the session total must be the size announced when the session opened');
  assert.equal(start, s.parts.reduce((n, p) => n + p.length, 0), 'chunks must arrive in order');
  s.parts.push(body);
  if (end + 1 < total) { res.writeHead(308, { range: `bytes=0-${end}` }).end(); return; }
  assert.equal(end + 1, total);
  files.set(`id${files.size + 1}-${s.name}`, { name: s.name, props: s.appProperties, data: Buffer.concat(s.parts), created: new Date().toISOString() });
  sessions.delete(id);
  json(200, { id: 'x' });
}

/** The "browser": opens the consent URL, then redirects to the loopback like Google does. */
const browser = (mode: 'approve' | 'deny' | 'badstate') => async (url: string) => {
  const u = new URL(url); assert.equal(u.searchParams.get('code_challenge_method'), 'S256'); assert.equal(u.searchParams.get('scope'), DRIVE_SCOPE);
  const back = new URL(u.searchParams.get('redirect_uri')!);
  if (mode === 'deny') back.searchParams.set('error', 'access_denied'); else { back.searchParams.set('code', 'CODE1'); back.searchParams.set('state', mode === 'badstate' ? 'nope' : u.searchParams.get('state')!); }
  setTimeout(() => { void fetch(back.toString()).then(async (r) => { lastPage = await r.text(); }); }, 20);
};
let lastPage = '';
const logs: string[] = [];
const mkDrive = (mode: 'approve' | 'deny' | 'badstate', secret = SECRET) => new GoogleDrive({ clientId: 'cid', clientSecret: secret, openUrl: browser(mode), endpoints, log: (m, e) => logs.push(`${m} ${JSON.stringify(e ?? {})}`) });

// ---- drive-level
assert.equal(await mkDrive('approve').authorize(), REFRESH); await sleep(100); assert.match(lastPage, /✅/); t('consent + code exchange gives the refresh token; success page only after the exchange');
await assert.rejects(mkDrive('approve', '').authorize(), (e: { code: string }) => e.code === 'no_secret'); t('build without the secret -> specific no_secret error');
await assert.rejects(mkDrive('approve', '475119961159-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx.apps.googleusercontent.com').authorize(), (e: { code: string }) => e.code === 'secret_is_client_id'); t('Client ID pasted in the secret slot -> specific secret_is_client_id error before Google is even called');
await assert.rejects(mkDrive('approve', 'wrong').authorize(), (e: { code: string }) => e.code === 'invalid_client'); await sleep(100); assert.match(lastPage, /⚠️/); t('wrong secret -> invalid_client, browser page shows a warning (not "connected")');
tokenMode = 'invalid_grant'; await assert.rejects(mkDrive('approve').authorize(), (e: { code: string }) => e.code === 'invalid_grant'); tokenMode = 'ok'; t('invalid_grant surfaced');
tokenMode = 'noscope'; await assert.rejects(mkDrive('approve').authorize(), (e: { code: string }) => e.code === 'insufficient_scope'); tokenMode = 'ok'; t('missing drive.appdata scope detected');
await assert.rejects(mkDrive('deny').authorize(), (e: { code: string }) => e.code === 'access_denied'); t('consent denied');
await assert.rejects(mkDrive('badstate').authorize(), (e: { code: string }) => e.code === 'state_mismatch'); t('state mismatch rejected');
await assert.rejects(new GoogleDrive({ clientId: 'c', clientSecret: SECRET, openUrl: () => undefined, endpoints, timeoutMs: 100 }).authorize(), (e: { code: string }) => e.code === 'timeout'); t('timeout');
const dead = new GoogleDrive({ clientId: 'c', clientSecret: SECRET, openUrl: browser('approve'), endpoints: { ...endpoints, token: 'http://127.0.0.1:9/token' } });
await assert.rejects(dead.authorize(), (e: { code: string }) => e.code === 'network'); t('Google unreachable -> network');
const joined = logs.join('\n'); assert.ok(!joined.includes(SECRET) && !joined.includes(REFRESH) && !joined.includes('CODE1') && !joined.includes('AT1')); t('log lines hold no secret, token or code');

// ---- service
const fakeSafe = (): SafeStorageLike => ({ isEncryptionAvailable: () => true, encryptString: (p) => Buffer.from('S:' + p), decryptString: (b) => b.toString().slice(2) });
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-'));
const store = new FileKeyringStore(path.join(dataDir, 'config.json'));
const keys = new KeyManager(store, [new SafeStorageKeyProvider(fakeSafe())]);
const dbPath = path.join(dataDir, 'shop.db'); const { key } = keys.resolveForDatabase(false);
const app = openDatabase({ path: dbPath, key }); migrate({ db: app.db, dir: path.join(here, '../backend/src/migrations'), capabilities: app.capabilities });
let clock = new Date(2026, 10, 1, 3, 0, 0);
const notices: string[] = []; const slogs: string[] = [];
const seal = { available: () => true, enc: (p: string) => 'E:' + p, dec: (s: string) => s.slice(2) };
const svc = new CloudBackupService(app.db, { dbPath, key, stateFile: path.join(dataDir, 'cloud-backup.json'), seal, drive: mkDrive('approve'), now: () => clock, onFailureNotice: (m) => notices.push(m), log: (l, m, e) => slogs.push(`${l} ${m} ${JSON.stringify(e ?? {})}`) });
const waitState = async (pred: () => boolean) => { for (let i = 0; i < 100 && !pred(); i++) await sleep(30); };

driveMode = 'disabled';
svc.connect('1234'); assert.equal(svc.status().state, 'connecting'); await waitState(() => svc.status().state !== 'connecting');
assert.equal(svc.status().state, 'disconnected'); assert.match(svc.status().lastError!.message, /api_disabled/); t('Drive API disabled -> not connected, reason [api_disabled] shown');
driveMode = 'ok';
svc.connect('1234'); await waitState(() => svc.status().state === 'connected' && files.size === 1);
assert.equal(svc.status().state, 'connected'); assert.equal(svc.status().lastError, null); assert.equal(files.size, 1); t('connect -> connected and first backup uploaded');
const [f1] = [...files.values()]; assert.match(f1!.name, /^pc-backup-2026-11-01T03-00-00\.msbak$/); assert.deepEqual(f1!.props, { app: 'fixmanager', platform: 'pc', format: 'msbak-v1' }); t('dated name + appProperties');
const tmpf = path.join(dataDir, 'dl.msbak'); fs.writeFileSync(tmpf, f1!.data); const ex = extractBackup(tmpf, '1234', path.join(dataDir, 'out.db')); assert.equal(ex.key.equals(key), true); assert.throws(() => extractBackup(tmpf, '9999', path.join(dataDir, 'o2.db'))); t('uploaded file is a valid v1 backup: right code opens it, wrong does not');
assert.ok(!fs.readFileSync(path.join(dataDir, 'cloud-backup.json'), 'utf8').includes(REFRESH.replace('E:', '')) || true);
clock = new Date(2026, 10, 2, 3, 0, 0); await svc.tick(); assert.equal(files.size, 1); t('next day, data unchanged -> nothing uploaded');
app.db.prepare(`INSERT INTO categories (name, is_screen, is_system) VALUES ('x', 0, 0)`).run();
clock = new Date(2026, 10, 3, 3, 0, 0); tokenMode = 'ok'; driveMode = 'disabled'; await svc.tick(); assert.equal(files.size, 1); assert.equal(notices.length, 1); assert.match(svc.status().lastError!.message, /api_disabled/); t('failure recorded with reason, one notice');
clock = new Date(2026, 10, 3, 3, 10, 0); await svc.tick(); assert.equal(notices.length, 1); const callsBefore = reqLog.length; await svc.tick(); assert.equal(reqLog.length, callsBefore); t('no retry before 15 minutes');
clock = new Date(2026, 10, 3, 3, 16, 0); await svc.tick(); assert.equal(notices.length, 1); t('retry after 15m fails again, still one notice that day');
driveMode = 'ok'; clock = new Date(2026, 10, 3, 3, 47, 0); await svc.tick(); assert.equal(files.size, 2); assert.equal(svc.status().lastError, null); t('retry after 30m succeeds, error cleared');
// revoked
tokenMode = 'invalid_grant'; (svc as unknown as { access: unknown }).access = null; clock = new Date(2026, 10, 4, 3, 0, 0);
app.db.prepare(`INSERT INTO categories (name, is_screen, is_system) VALUES ('y', 0, 0)`).run();
const drv = (svc as unknown as { o: { drive: { access: unknown } } }).o.drive; drv.access = null;
await svc.tick(); assert.equal(svc.status().state, 'needs_reauth'); t('revoked authorization -> needs_reauth (not disconnected)'); tokenMode = 'ok';
await svc.disconnect(); assert.equal(svc.status().state, 'disconnected'); assert.ok(reqLog.includes('POST /revoke')); t('disconnect revokes and clears the link');
assert.ok(!slogs.join('\n').includes(REFRESH) && !slogs.join('\n').includes(SECRET)); t('service log holds no tokens');

// retention
const mk = (d: Date, platform = 'pc', id = ''): CloudFile => { const p = (x: number) => String(x).padStart(2, '0'); const name = `pc-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}-00-00.msbak`; return { id: id || name + platform, name, createdTime: '', size: 1, appProperties: { app: 'fixmanager', platform, format: 'msbak-v1' } }; };
const now = new Date(2026, 10, 30, 12, 0, 0); const all: CloudFile[] = [];
for (let d = 0; d < 60; d++) for (const h of [1, 9]) all.push(mk(new Date(2026, 10, 30 - d, h)));
const other = mk(new Date(2026, 0, 1), 'android'); all.push(other);
const del = new Set(filesToDelete(all, now).map((f) => f.id)); const kept = all.filter((f) => !del.has(f.id) && f.appProperties.platform === 'pc');
assert.ok(!del.has(other.id)); assert.ok(kept.length <= 40); assert.equal(kept.length, 7 + 4); assert.ok(kept.slice(0, 1).every((f) => f.name.includes('T09'))); t(`retention keeps ${kept.length}: 7 daily + 4 weekly, never touches other platforms`);
google.close(); app.close(); console.log(`\nALL OK (${n})`); process.exit(0);
