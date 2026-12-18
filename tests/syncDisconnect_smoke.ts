// Run: npx tsx tests/syncDisconnect_smoke.ts (from the repo root)
//
// Owner report 17 Dec 2026: he pressed «فصل الحساب» on the PC and sync/bootstrap
// started on its own. Explicit disconnect must stop the exchange and the 5s timer,
// stay stopped (the timer never arms without a session), and the card must say
// disconnected plainly until he reconnects.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';

let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-disconnect-'));
const o = openDatabase({ path: path.join(tmp, 'pc.db'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const cfg = { projectId: 'demo-shop', apiKey: 'unused' };
const svc = new SyncService({ db: o.db, device: 'pc', peer: 'android', firebase: () => cfg });

// no session: the timer never arms, status says disconnected
svc.startAutoRun(20);
assert.equal(svc.autoRunning(), false);
t('auto-run never arms without a session');
let status = await svc.status();
assert.equal(status.signedIn, false);
t('status reports signedIn=false while disconnected');

// connect: session + timer
const client = createFirestoreClient(cfg);
client.setShopId('shop-uid-1');
client.useToken('shop-uid-1', 'shop-uid-1');
svc.setQueueSession(client, 'shop-uid-1');
svc.startAutoRun(20);
assert.equal(svc.autoRunning(), true);
status = await svc.status();
assert.equal(status.signedIn, true);
t('reconnect arms the exchange again');

// disconnect: timer stops, card says stopped, run refuses
svc.setQueueSession(null, null, { explicitDisconnect: true }); // owner pressed «فصل الحساب»
assert.equal(svc.autoRunning(), false);
status = await svc.status();
assert.equal(status.signedIn, false);
assert.match(status.problem?.message ?? '', /مفصول/);
t('disconnect stops the timer and the card says so');
svc.startAutoRun(20);
assert.equal(svc.autoRunning(), false);
t('timer stays stopped after disconnect until reconnect');
let refused = '';
try { await svc.run(); } catch (e) { refused = (e as Error).message; }
assert.match(refused, /Google/);
t('a manual run while disconnected refuses instead of exchanging');

console.log(`\n${n} passed, 0 failed`);
