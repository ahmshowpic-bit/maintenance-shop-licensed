// FixManager 121 root-fix integration proof (local only).
// Bootstrapping publishBootstrap throws yet steady supplier changes publish/
// apply exactly once both ways; changes() throws then heals with ack once;
// head publish denial + lost response adopt the frozen wire doc; backoff,
// coalescing, listener-idle quota, uid-less snapshot backfill.
import { makeWorld, claim, pairAndBootstrap, count, checker, type Device } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { readControl, writeControl, publishBootstrap } from '../backend/src/core/sync/protocol';
import { createSyncSupervisor, supervise, shouldTouchFirebase } from '../backend/src/core/sync/supervisor';
import { queueIdentity } from '../backend/src/core/sync/firestoreListen';


const { check, done } = checker();
const due = async (d: Device) =>
  (await count(d.db, 'SELECT COALESCE(SUM(total_cost),0) AS n FROM supplier_purchases'))
  - (await count(d.db, 'SELECT COALESCE(SUM(amount),0) AS n FROM supplier_payments'));
const purchasesOf = async (d: Device, total: number) =>
  count(d.db, 'SELECT COUNT(*) AS n FROM supplier_purchases WHERE total_cost = ?', total);

// --- listener identity + idle quota ---
check('listener reuses signed-in app, never Firebase token as Google credential',
  queueIdentity({ app: {}, idToken: 'firebase-token' }) === 'app' && queueIdentity({}) === 'none');
const idle = { verified: true, listenerLive: true, pending: 0, peerPending: 3, waiting: 0, conflicts: 0, duplicates: 0, reconcileNeeded: false, backupDue: false, pairingOrTransfer: false };
check('listener live + peerPending: idle touches Firebase zero times', !shouldTouchFirebase(idle));
check('peer work opens the exchange gate even while listener is live', shouldTouchFirebase({ ...idle, peerHasWork: true }));
check('peer work still cannot touch Firebase while hidden or unpaired',
  !shouldTouchFirebase({ ...idle, peerHasWork: true, visible: false }) && !shouldTouchFirebase({ ...idle, peerHasWork: true, paired: false }));
check('supervisor peerPending + live listener forces no exchange',
  !supervise({ watchRunning: true, listenerHealthy: true, sessionAlive: true, explicitlyDisconnected: false, pending: 0, peerPending: 3, pendingStuckMs: 0, peerOnline: true, conflicts: 0, duplicates: 0, reconcileNeeded: false }).actions.includes('run-exchange'));
check('hidden/pre-pairing quota zero preserved',
  !shouldTouchFirebase({ ...idle, visible: false, pending: 5 }) && !shouldTouchFirebase({ ...idle, paired: false, pending: 5 }));

// --- supervisor backoff counts + delays ---
{
  const delays: number[] = [];
  const sup = createSyncSupervisor({
    intervalMs: 5_000,
    probe: async () => ({ watchRunning: true, sessionAlive: true, explicitlyDisconnected: false, pending: 2, pendingStuckMs: 120_000, peerOnline: true, conflicts: 0, duplicates: 0, reconcileNeeded: false }),
    heal: async () => { throw new Error('exchange-incomplete'); },
    schedule: (_fn, ms) => { delays.push(ms); return delays.length; },
    cancel: () => undefined,
  });
  await sup.tick(); await sup.tick(); await sup.tick();
  check('supervisor heal failure backs off 5s/15s/30s', sup.attempts() === 3 && delays.includes(15_000) && delays.includes(30_000), `attempts=${sup.attempts()} delays=${delays.join(',')}`);
  sup.stop();
}


const { pc, phone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO suppliers (name, phone) VALUES ('مورد','0000000000')");
await pc.db.run("INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount) VALUES (1,'رصيد',1,246900,246900,0)");
await pairAndBootstrap(pc, phone);
check('starting supplier due 2,469 both', await due(pc) === 246900 && await due(phone) === 246900,
  `pc=${await due(pc)} phone=${await due(phone)}`);

// --- A: PC bootstrapping/owing-reconcile, publishBootstrap throws, PC->phone steady still lands ---
await pc.db.run("INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount) VALUES (1,'فاتورة كمبيوتر',1,25000,25000,0)");
const control0 = await readControl(pc.client);
if (!control0) throw new Error('no control');
const gen = control0.generation + 1;
await writeControl(pc.client, { ...control0, generation: gen, phoneState: 'bootstrapping' });
await pc.db.run("UPDATE sync_bootstrap SET state='bootstrapping', generation=?, detail='owing-reconcile' WHERE id=1", gen);
const pcAny = pc.client as unknown as Record<string, (...a: never[]) => Promise<unknown>>;
const origPatch = pc.client.patchDoc.bind(pc.client);
pcAny.patchDoc = async (path: string, fields: never) => {
  if (path.startsWith('bootstrap/')) throw new Error('bootstrap publish boom');
  return origPatch(path, fields);
};
const pcTickA = await firestoreExchange(pc.db, pc.ctx);
check('publishBootstrap throw contained, reconcile error named', pcTickA.errors.some((e) => e.includes('bootstrap-publish')), pcTickA.errors.join(' | '));
check('PC steady supplier change publishes despite bootstrap throw', pcTickA.sent >= 1 && pcTickA.failed.length === 0,
  JSON.stringify({ sent: pcTickA.sent, failed: pcTickA.failed }));
await phone.db.run("DELETE FROM settings WHERE key='sync_last_rest_drain_at'");
const phoneTickA = await firestoreExchange(phone.db, phone.ctx);
check('phone applies 2,469 -> 2,719 exactly once', await due(phone) === 271900 && await purchasesOf(phone, 25000) === 1,
  `due=${await due(phone)} read=${phoneTickA.read} errors=${phoneTickA.errors.join(' | ')}`);
await firestoreExchange(pc.db, pc.ctx);
await phone.db.run("DELETE FROM settings WHERE key='sync_last_rest_drain_at'");
await firestoreExchange(phone.db, phone.ctx);
check('repeat ticks do not duplicate supplier purchase', await due(phone) === 271900 && await purchasesOf(phone, 25000) === 1);

// --- B: phone -> PC while bootstrap still wedged ---
await phone.db.run("INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount) VALUES (1,'فاتورة هاتف',1,10000,10000,0)");
for (let i = 0; i < 4; i++) {
  await firestoreExchange(phone.db, phone.ctx);
  await firestoreExchange(pc.db, pc.ctx);
  if (await due(pc) === 281900) break;
}
check('phone supplier change reaches PC exactly once despite wedged bootstrap',
  await due(pc) === 281900 && await purchasesOf(pc, 10000) === 1, `pc due=${await due(pc)}`);
pcAny.patchDoc = origPatch as never;

// --- C: changes() throws both, then heals, ack exactly once ---
await phone.db.run("INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount) VALUES (1,'فاتورة ثانية',1,5000,5000,0)");
const phoneAny = phone.client as unknown as Record<string, (...a: never[]) => Promise<unknown>>;
const origPhoneChanges = phone.client.changes.bind(phone.client);
const origPcChanges = pc.client.changes.bind(pc.client);
phoneAny.changes = async () => { throw new Error('changes boom phone'); };
pcAny.changes = async () => { throw new Error('changes boom pc'); };
await phone.db.run("DELETE FROM settings WHERE key='sync_last_rest_drain_at'");
const phoneTickC = await firestoreExchange(phone.db, phone.ctx);
check('drain changes() throw contained, publish success kept', phoneTickC.sent >= 1 && phoneTickC.errors.some((e) => e.includes('drain')),
  JSON.stringify({ sent: phoneTickC.sent, errors: phoneTickC.errors }));
await pc.db.run("DELETE FROM settings WHERE key='sync_last_rest_drain_at'");
const pcTickC = await firestoreExchange(pc.db, pc.ctx);
check('PC drain throw contained in summary', pcTickC.errors.some((e) => e.includes('drain')), pcTickC.errors.join(' | '));
check('nothing applied while changes() down', await due(pc) === 281900);
phoneAny.changes = origPhoneChanges as never;
pcAny.changes = origPcChanges as never;
await pc.db.run("DELETE FROM settings WHERE key='sync_last_rest_drain_at'");
await firestoreExchange(pc.db, pc.ctx);
check('healed drain applies exactly once', await due(pc) === 286900 && await purchasesOf(pc, 5000) === 1, `pc due=${await due(pc)}`);
await phone.db.run("DELETE FROM settings WHERE key LIKE 'sync_ack_read:%'");
await firestoreExchange(phone.db, phone.ctx);
const ackedC = await count(phone.db, "SELECT COUNT(*) AS n FROM change_log WHERE tbl='supplier_purchases' AND acked_at IS NOT NULL");
await phone.db.run("DELETE FROM settings WHERE key LIKE 'sync_ack_read:%'");
await firestoreExchange(phone.db, phone.ctx);
check('ack lands once and stays settled', ackedC >= 1
  && await count(phone.db, "SELECT COUNT(*) AS n FROM change_log WHERE tbl='supplier_purchases' AND acked_at IS NOT NULL") === ackedC);

// --- D: head publish denial surfaces, frozen wire, lost response adopts ---
await pc.db.run("INSERT INTO supplier_purchases (supplier_id,item_name,quantity,unit_cost,total_cost,paid_amount) VALUES (1,'فاتورة أخيرة',1,2500,2500,0)");
const origPublish = pc.client.publish.bind(pc.client);
let publishMode: 'deny' | 'lost' | 'ok' = 'deny';
const publishedDocs: string[] = [];
pcAny.publish = async (doc: never) => {
  publishedDocs.push(JSON.stringify(doc));
  if (publishMode === 'deny') throw new Error('firestore commit 403: PERMISSION_DENIED');
  const out = await origPublish(doc);
  if (publishMode === 'lost') throw new Error('response lost');
  return out;
};
const denyTick = await firestoreExchange(pc.db, pc.ctx);
check('head publish denial surfaces in summary.failed', denyTick.failed.length >= 1 && /403/.test(denyTick.failed[0]!.why),
  JSON.stringify(denyTick.failed));
const frozen = await pc.db.get<{ wire_json: string }>(
  "SELECT wire_json FROM change_log WHERE tbl='supplier_purchases' AND sent_at IS NULL AND superseded_at IS NULL ORDER BY seq DESC LIMIT 1");
check('complete wire doc frozen before publish', !!frozen?.wire_json && frozen.wire_json === publishedDocs[0]);
publishMode = 'lost';
const lostTick = await firestoreExchange(pc.db, pc.ctx);
check('lost response retry republishes byte-identical frozen doc',
  publishedDocs.length >= 2 && publishedDocs[1] === publishedDocs[0] && lostTick.failed.length >= 1);
publishMode = 'ok';
const adoptTick = await firestoreExchange(pc.db, pc.ctx);
check('already-exists matching identity adopted, queue unblocks', adoptTick.sent >= 1 && adoptTick.failed.length === 0,
  JSON.stringify({ sent: adoptTick.sent, failed: adoptTick.failed }));
pcAny.publish = origPublish as never;
await phone.db.run("DELETE FROM settings WHERE key='sync_last_rest_drain_at'");
await firestoreExchange(phone.db, phone.ctx);
check('adopted change applies on phone exactly once', await due(phone) === 289400 && await purchasesOf(phone, 2500) === 1,
  `phone due=${await due(phone)}`);

// --- coalescing: 5 concurrent ticks = at most current + one rerun ---
{
  const origGet = pc.client.getDoc.bind(pc.client);
  let controlReads = 0;
  pcAny.getDoc = async (path: string) => {
    if (path === 'control/state') { controlReads += 1; await new Promise((r) => setTimeout(r, 40)); }
    return origGet(path);
  };
  await Promise.all(Array.from({ length: 5 }, () => firestoreExchange(pc.db, pc.ctx)));
  pcAny.getDoc = origGet as never;
  check('concurrent exchange ticks coalesce (no FIFO stacking)', controlReads <= 2, `controlReads=${controlReads}`);
}

// --- publishBootstrap backfills uid-less row instead of throwing snapshot ---
{
  const cat = await pc.db.get<{ id: number }>('SELECT id FROM categories ORDER BY id LIMIT 1');
  if (cat) await pc.db.run("DELETE FROM sync_uid WHERE tbl='categories' AND local_id=?", cat.id);
  const control = await readControl(pc.client);
  const manifest = await publishBootstrap(pc.db, pc.client, control?.generation ?? gen, control?.phoneInstance ?? '');
  const backfilled = cat
    ? await count(pc.db, "SELECT COUNT(*) AS n FROM sync_uid WHERE tbl='categories' AND local_id=?", cat.id) : 1;
  check('publishBootstrap backfills missing sync_uid, snapshot publishes', manifest.ready && backfilled === 1);
}
done();
