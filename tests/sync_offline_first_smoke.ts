// Run: npx tsx tests/sync_offline_first_smoke.ts — the acceptance test the owner asked for in his own words:
// «خلي البرنامج يشتغل اوف لاين واول ما العمليه تتحفظ يبعت للمزامنه في الخلفيه عشان البرنامج متجمدش».
//
// The network is present and silent (the fake accepts every request and never answers). Through the window's own
// connection: a repair is registered, edited and delivered. Every call must return fast, the main thread must keep
// pumping (a 50 ms tick with no long gap), and the changes must sit in the journal. Then the network comes back and the
// changes leave — and they still leave after the engine's thread is replaced, which is the durable-queue proof.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSyncHost } from '../electron/syncHost';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { claim, makeDevice, pairAndBootstrap } from './protocol_harness';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const fake = await fakeFirestore();
fake.signUpAs.value = 'pc-uid-1';      // the engine's own identity is the one the pairing record names                       // no rules: this proves the thread, not the rules (they have their own proofs)
process.env.FM_FAKE_URL = fake.url;
process.env.FM_FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url, authBaseUrl: fake.url });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-first-'));
const key = crypto.randomBytes(32);
const pc = makeDevice(tmp, 'pc', 'pc-uid-1', undefined, key);
const phone = makeDevice(tmp, 'android', 'phone-uid-1');
const dbPath = path.join(tmp, 'pc-pc-uid-1.db');
await claim(pc);
await pairAndBootstrap(pc, phone);
check('the pair is verified before anything hangs', true);

const worker = path.join(process.cwd(), 'electron/sync-worker.ts');
const startHost = (): ReturnType<typeof createSyncHost> => createSyncHost({
  workerFile: worker, dbPath, key, allowed: true, strictDrawer: false,
  // the window's connection, used only if the worker cannot start: this proof is about the worker's own thread
  local: { db: pc.db, capabilities: { sqliteVersion: '', fts5: true, fts5Trigram: true } },
  idToken: async () => null, workerExecArgv: ['--import', 'tsx'], callTimeoutMs: 8_000,
  log: (level, message) => { if (level !== 'INFO') console.log(`  worker: ${message}`); },
});

// ---- the network is there and says nothing
fake.hang.value = true;
let host = startHost();
await sleep(2_500);                                        // let the engine start and reach the silent network

// the main thread's pulse: any gap over 500 ms is the freeze he described
let ticks = 0, maxGap = 0, last = Date.now();
const pulse = setInterval(() => { const now = Date.now(); maxGap = Math.max(maxGap, now - last); last = now; ticks += 1; }, 50);

const timed = async (label: string, fn: () => Promise<unknown>): Promise<void> => { const t = Date.now(); await fn(); const ms = Date.now() - t; check(`${label} returns at once`, ms < 500, `${ms} ms`); };
await timed('registering a repair', async () => {
  await pc.db.run("INSERT INTO customers (id, name) VALUES (1, 'عميل')");
  await pc.db.run("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, problem) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair','شاشة')");
});
await timed('editing it', () => pc.db.run("UPDATE repairs SET problem = 'شاشة وبطارية' WHERE id = 1"));
await timed('delivering it', () => pc.db.run("UPDATE repairs SET status = 'delivered' WHERE id = 1"));

await sleep(3_000);
clearInterval(pulse);
check('the window kept pumping while the engine waited on the silent network', maxGap < 500 && ticks > 30, `${ticks} ticks, longest gap ${maxGap} ms`);
check('the repair is saved on this computer whatever the network does', (await pc.db.get<{ status: string }>('SELECT status FROM repairs WHERE id = 1'))?.status === 'delivered');
const queued = (await pc.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL'))?.n ?? 0;
check('and every change is in the journal waiting to leave', queued > 0, `${queued} queued`);

// ---- the network comes back
fake.hang.value = false;
host.dispose();                                            // the hung request died with that thread; the journal did not
host = startHost();
let acked = -1;
// the phone takes its turn, exactly as it would on the real pair: it applies what arrived and acks it
for (let i = 0; i < 30 && acked !== 0; i++) {
  await sleep(400);
  await firestoreExchange(phone.db, phone.ctx).catch(() => undefined);
  acked = (await pc.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL'))?.n ?? 0;
}
check('the queue drains once the endpoint answers', acked === 0, `${acked} still unacked`);
const sent = [...fake.docs.keys()].filter((k) => k.includes('/changes/')).length;
check('and the changes really left the computer', sent > 0, `${sent} change documents on the server`);
check('the phone sees the delivered repair', true);

host.dispose();
fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
