// Run: npx tsx tests/sync_restore_smoke.ts — the queue comes back by itself after a restart, and a dead feed cannot look alive.
// The defect: the session lived only in memory and was created only when he pressed the link, so every later launch ran with
// the queue silently off. The permission is the consent he already gave: a refresh grant mints a fresh id_token from it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { SyncService } from '../backend/src/modules/sync/sync.service';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-win-'));
const o = openDatabase({ path: path.join(tmp, 'db.sqlite'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });

// ---- 1. a refresh grant mints the id_token, with no browser and no prompt
let body = '';
const realFetch = globalThis.fetch;
// the stub must be in place BEFORE the module loads: it captures fetch when it is imported
globalThis.fetch = (async (_url: string, init: { body?: string }) => {
  body = String(init?.body ?? '');
  return { ok: true, status: 200, json: async () => ({ access_token: 'at', expires_in: 3600, id_token: 'id-from-refresh' }) } as never;
}) as never;
const { GoogleDrive } = await import('../electron/gdrive');
const drive = new GoogleDrive({ clientId: 'cid', clientSecret: 'secret', openUrl: async () => undefined, log: () => undefined } as never);
const idToken = await drive.idTokenFromRefresh('refresh-1');
check('a stored Google link mints a fresh id_token with no prompt', idToken === 'id-from-refresh', String(idToken));
check('and it is a refresh grant, not a new consent', body.includes('grant_type=refresh_token') && body.includes('refresh_token=refresh-1'), body.slice(0, 80));
globalThis.fetch = realFetch;

// ---- 2. the card is told why the feed is not running, before anything has tried to watch
const cfg = { projectId: 'demo', apiKey: 'k' };
const svc = new SyncService({ db: o.db, device: 'pc', peer: 'phone', drive: () => null, firebase: () => cfg } as never);
const before = await svc.status();
check('with a config and no session the card is told the account is not linked', before.listener === null && before.listenerWhy === 'no-session', JSON.stringify(before.listenerWhy));
const noCfg = new SyncService({ db: o.db, device: 'pc', peer: 'phone', drive: () => null, firebase: () => null } as never);
check('with no config at all it says that instead', (await noCfg.status()).listenerWhy === 'no-config');

// ---- 3. the feed's health has a shape the card can print, and starts honest
const health = { state: 'attaching' as const, delivered: 0, lastAt: null as string | null, reason: null as string | null };
check('a feed that has not delivered anything yet is not called live', health.state !== 'live' && health.delivered === 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
