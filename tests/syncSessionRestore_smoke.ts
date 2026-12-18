// Run: npx tsx tests/syncSessionRestore_smoke.ts
// Owner, 18 Dec 2026: Drive connected, account linked, sync card said unlinked and pairing
// approval never happened; he will not disconnect/re-link all day. Expired token + valid
// stored grant must heal itself; dead grant blocks pairing with one re-link in the sync
// card; restart restores; explicit disconnect alone stays stopped.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { fakeFirestore } from './firestore_fake';
import { fakeAuth } from './auth_fake';

let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-session-restore-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const fake = await fakeFirestore({ enforceRules: true });
const auth = await fakeAuth();
const cfg = { projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url, authBaseUrl: auth.url };
const SHOP = 'shop-uid-1';
const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: caps });
  return o.db;
};
const shopClient = () => {
  const c = createFirestoreClient(cfg);
  c.setShopId(SHOP); c.useToken(SHOP, SHOP);
  return c;
};

// 1. Expired access/Firebase token, valid refresh grant: status heals itself, pairing proceeds.
{
  const db = open('pc1.db');
  let restores = 0;
  const svc = new SyncService({ db, device: 'pc', peer: 'android', firebase: () => cfg,
    restoreSession: async () => { restores++; svc.setQueueSession(shopClient(), SHOP); return true; } });
  const status = await svc.status();
  assert.equal(status.signedIn, true);
  assert.equal(restores, 1);
  t('expired token + valid grant: status restores the session with no owner action');
  const pairing = await svc.startPairing();
  assert.match(pairing.code, /^\d{6}$/);
  t('pairing code generation proceeds after automatic restore');
  // Session dies mid-run: heals again by itself.
  svc.sessionDied();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await svc.status()).signedIn, true);
  assert.ok(restores >= 2);
  t('session death mid-run restores itself, no disconnect/re-link cycle');
  svc.stopAutoRun();
}

// 2. Dead grant: pairing blocked, clear formal message naming the sync card.
{
  const db = open('pc2.db');
  const svc = new SyncService({ db, device: 'pc', peer: 'android', firebase: () => cfg,
    restoreSession: async () => false });
  let refused = '';
  try { await svc.startPairing(); } catch (e) { refused = (e as Error).message; }
  assert.match(refused, /بطاقة المزامنة/);
  assert.doesNotMatch(refused, /بطاقة النسخ الاحتياطي/);
  assert.equal((await svc.status()).signedIn, false);
  t('dead grant: pairing blocked until re-link, one action in the sync card');
}

// 3. Restart/update with stored grant: new service instance restores on first status.
{
  const db = open('pc3.db');
  const svc = new SyncService({ db, device: 'pc', peer: 'android', firebase: () => cfg,
    restoreSession: async () => { svc.setQueueSession(shopClient(), SHOP); return true; } });
  svc.startAutoRun(20);
  assert.equal(svc.autoRunning(), true);
  assert.equal((await svc.status()).signedIn, true);
  t('restart with stored grant restores sync and arms the exchange');
  svc.stopAutoRun();
}

// 4. Explicit disconnect: restore never resurrects it.
{
  const db = open('pc4.db');
  let restores = 0;
  const svc = new SyncService({ db, device: 'pc', peer: 'android', firebase: () => cfg,
    restoreSession: async () => { restores++; svc.setQueueSession(shopClient(), SHOP); return true; } });
  svc.setQueueSession(shopClient(), SHOP);
  svc.setQueueSession(null, null, { explicitDisconnect: true });
  assert.equal((await svc.status()).signedIn, false);
  assert.equal(restores, 0);
  svc.startAutoRun(20);
  assert.equal(svc.autoRunning(), false);
  t('explicit disconnect stays stopped; auto-restore never overrides the owner');
}

await fake.close();
await auth.close();
console.log(`\n${n} passed, 0 failed`);
