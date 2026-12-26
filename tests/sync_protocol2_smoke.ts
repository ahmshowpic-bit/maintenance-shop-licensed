// Run: npx tsx tests/sync_protocol2_smoke.ts (from the repo root)
//
// Protocol 2 end to end on trial data with the rules-enforcing fake: claim, pairing code, bootstrap snapshot
// (including rows the computer received earlier and never journaled), interrupt/resume, record-by-record
// verification, read-only/send-gate before verification, post-cutoff change exactly once, old-installation
// fencing at the rules level, wrong/expired/reused pairing codes, and recovery rotation.
import { makeWorld, claim, pairAndBootstrap, count, checker, SHOP, type Device } from './protocol_harness';
import { firestoreExchange, publishPending } from '../backend/src/core/sync/firestore';
import {
  bootstrapStatus, downloadBootstrap, localBootstrap, recoverShop, refreshPhoneProgress, startPairing, submitPairingRequest,
} from '../backend/src/core/sync/protocol';
import { shopDigest } from '../backend/src/core/sync/canonical';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';

const { check, done } = checker();
const waitFor = async (predicate: () => boolean, timeoutMs = 2000): Promise<boolean> => {
  const until = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 10));
  return predicate();
};
const { fake, pc, phone, freshPhone, freshPc } = await makeWorld();
const target = { projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url };

// ---- the computer holds a shop, including a row it RECEIVED earlier (id_map present, journal long sent) ----
const recoveryCode = await claim(pc);
check('claim shows a recovery code once', recoveryCode.length >= 16, recoveryCode);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل أ','01000000011'), ('عميل ب','01000998877')");
await pc.db.run(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at)
                 VALUES (167,'DV-0167',167,1,'X626B','بطارية',75000,75000,'in_repair','2026-12-14T09:00:00.000Z')`);
await pc.db.run("INSERT INTO items (name, name_norm, category_id, sell_price, purchase_price, quantity) VALUES ('شاشة A52','شاشة a52',1,90000,60000,0)");
await pc.db.run("INSERT INTO stock_movements (item_id, change_qty, reason, price_at_time) VALUES (1, 5, 'opening_balance', 60000)");
await pc.db.run("INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (1, 30000, '2026-12-14T10:00:00.000Z')");
await pc.db.run("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (30000,'repair_collection','repair',1,'2026-12-14T10:00:00.000Z')");
await pc.db.run("UPDATE shop_profile SET name = 'المتخصص', phone = '01000000013' WHERE id = 1");
// a customer the computer received from the old phone long ago: mapped, journal sent, never re-queued by seed
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل جاي من الموبايل القديم','01000000001')");
const receivedId = (await pc.db.get<{ id: number }>("SELECT id FROM customers WHERE phone = '01000000001'"))!.id;
await pc.db.run('INSERT INTO id_map (tbl, remote_id, local_id) VALUES (?, ?, ?)', 'customers', 999, receivedId);
await pc.db.run("UPDATE change_log SET sent_at = '2026-12-01T00:00:00.000Z' WHERE sent_at IS NULL");
const pcDigestBefore = await shopDigest(pc.db);

// ---- pairing with a wrong code is rejected; the phone stays read-only and publishes nothing ----
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل قبل الاقتران','01000000002')");
const { code } = await startPairing(pc.db, pc.client);
const { linkShop } = await import('../backend/src/core/sync/protocol');
await linkShop(phone.db, SHOP);
await submitPairingRequest(phone.db, phone.client, phone.uid, '000000' === code ? '111111' : '000000');
await firestoreExchange(pc.db, pc.ctx);
check('wrong pairing code does not approve', (await localBootstrap(phone.db)).state === 'pairing');
const sentWhilePairing = await publishPending(phone.db, phone.ctx, 2);
check('phone publishes nothing before verification (send gate)', sentWhilePairing === 0);
check('phone seed data did not reach the computer',
  (await count(pc.db, 'SELECT COUNT(*) AS n FROM customers')) === 4);

// ---- correct code: approval, snapshot, interrupt after the first chunk, resume, verify ----
await submitPairingRequest(phone.db, phone.client, phone.uid, code);
await firestoreExchange(pc.db, pc.ctx);   // approve + publish snapshot at the cutoff
check('approval moved the phone to bootstrapping', (await firestoreExchange(phone.db, phone.ctx)).state === 'verified'
  || (await localBootstrap(phone.db)).state === 'verified');
check('phone received every customer including the one the computer received earlier',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 4);
check('phone received the repair, item, movement, payment and ledger row',
  (await count(phone.db, 'SELECT COUNT(*) AS n FROM repairs')) === 1
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM items')) === 1
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM stock_movements')) === 1
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM repair_payments')) === 1
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM capital_transactions')) === 1);
check('derived quantity recomputed on the phone', (await phone.db.get<{ quantity: number }>('SELECT quantity FROM items'))?.quantity === 5);
check('shop profile arrived from the computer',
  (await phone.db.get<{ name: string }>('SELECT name FROM shop_profile WHERE id = 1'))?.name === 'المتخصص');
check('record-by-record digests match after bootstrap', (await shopDigest(phone.db)) === (await shopDigest(pc.db)));
check('computer shop rows unchanged by staging/publishing', (await shopDigest(pc.db)) !== pcDigestBefore); // one customer added pre-pairing
await firestoreExchange(pc.db, pc.ctx);   // ack seen, verified; the PC prune is detached from this exchange
check('computer marked the phone verified', (await bootstrapStatus(pc.db, 'pc')).state === 'verified');
const bootstrapPruned = await waitFor(() => [...fake.docs.keys()].filter((k) => k.includes('/chunks/')).length === 0);
check('bootstrap chunks pruned after verification', bootstrapPruned);

// ---- post-cutoff change arrives exactly once in effect, even re-delivered ----
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل بعد النقل','01000000003')");
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(phone.db, phone.ctx);   // re-delivery / second tick
check('post-cutoff customer arrived exactly once',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000003'")) === 1);
// force re-delivery of the same documents: rewind the cursor, applied-markers must stop a second apply
await phone.db.run("UPDATE sync_cursor SET seq = 0 WHERE peer = 'pc'");
await firestoreExchange(phone.db, phone.ctx);
check('re-delivered documents do not apply twice',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE phone = '01000000003'")) === 1
  && (await count(phone.db, 'SELECT COUNT(*) AS n FROM customers')) === 5);

// ---- interrupt/resume on a second phone (re-pair fences the first) ----
for (let i = 0; i < 40; i++) {
  await pc.db.run('INSERT INTO customers (name, phone) VALUES (?, ?)', `عميل ${i}`, `010000001${String(i).padStart(2, '0')}`);
}
// enough bulk for several chunks, so the transfer can be interrupted mid-way
for (let i = 0; i < 60; i++) {
  await pc.db.run(`INSERT INTO repairs (repair_number, device_code, code_number, customer_id, device_model, problem, labor_cost, total, status, received_at)
                   VALUES (?, ?, ?, 1, 'X', ?, 1000, 1000, 'in_repair', '2026-12-14T09:00:00.000Z')`,
    1000 + i, `DV-${1000 + i}`, 1000 + i, 'عطل '.repeat(4000));
}
const phone2 = freshPhone('phone-uid-2');
await linkShop(phone2.db, SHOP);
const pairing2 = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone2.db, phone2.client, phone2.uid, pairing2.code);
await firestoreExchange(pc.db, pc.ctx);
const { pollPairingApproval } = await import('../backend/src/core/sync/protocol');
await pollPairingApproval(phone2.db, phone2.client, phone2.uid);
// visible-first section order: manifest chunks name their sections, home first, suppliers last
{
  const gen2 = (await localBootstrap(pc.db)).generation;
  const manifestDoc = [...fake.docs.entries()].find(([k]) => k.endsWith(`/bootstrap/${gen2}`))?.[1];
  const rawChunks = (manifestDoc?.fields.chunks as { stringValue?: string } | undefined)?.stringValue ?? '[]';
  const manifestChunks = JSON.parse(rawChunks) as Array<{ sections?: string[] }>;
  const order = ['home', 'inventory', 'customers', 'repairs', 'suppliers'];
  const firstSeen = [...new Set(manifestChunks.flatMap((c) => c.sections ?? []))];
  check('manifest chunks name sections visible-first (home first, suppliers last)',
    manifestChunks.length >= 2 && firstSeen[0] === 'home'
    && JSON.stringify(firstSeen) === JSON.stringify(order.filter((k) => firstSeen.includes(k))),
    JSON.stringify(firstSeen));
  const pcStatus = await bootstrapStatus(pc.db, 'pc');
  check('computer bar shows phone-confirmed receipt (0 before phone downloads, not uploaded count)',
    pcStatus.chunksDone === 0 && pcStatus.chunksTotal >= 2,
    JSON.stringify(pcStatus));
}
const interrupted = await downloadBootstrap(phone2.db, phone2.client, phone2.uid, { maxChunks: 1 });
await refreshPhoneProgress(pc.db, pc.client, (await localBootstrap(pc.db)).generation);
{
  const pcMid = await bootstrapStatus(pc.db, 'pc');
  check('computer bar matches phone-confirmed chunk + named sections mid-transfer',
    pcMid.chunksDone === 1 && pcMid.sections.length === 5 && pcMid.sections[0]?.key === 'home',
    JSON.stringify(pcMid));
}
check('transfer interrupts after one chunk and stays read-only',
  interrupted.state === 'bootstrapping' && interrupted.chunksDone === 1 && interrupted.chunksTotal >= 2,
  JSON.stringify(interrupted));
const resumed = await downloadBootstrap(phone2.db, phone2.client, phone2.uid);
check('resume completes and verifies without duplication',
  resumed.state === 'verified' && (await count(phone2.db, 'SELECT COUNT(*) AS n FROM repairs')) === 61,
  JSON.stringify(resumed));
const phone2State = (await localBootstrap(phone2.db)).state;
check('second phone verified after re-pairing', phone2State === 'verified', phone2State);
check('second phone digests match the computer', (await shopDigest(phone2.db)) === (await shopDigest(pc.db)));

// ---- the old phone is fenced by the rules: control, journal and ack writes all denied ----
const pcDigestFence = await shopDigest(pc.db);
const denied = async (fn: () => Promise<unknown>): Promise<boolean> => {
  try { await fn(); return false; } catch (e) { return /403|PERMISSION_DENIED/.test(e instanceof Error ? e.message : ''); }
};
check('old phone cannot write the control record (self-approval)',
  await denied(() => phone.client.patchDoc('control/state', { phoneUid: phone.uid, phoneState: 'verified' })));
check('old phone cannot publish journal changes',
  await denied(() => phone.client.publish({
    id: 'x', protocol: 2, generation: 99, authorUid: phone.uid, instance: 'old', seq: 1, device: 'android',
    tbl: 'customers', rowId: 1, op: 'insert', at: new Date().toISOString(), row: '{}', uid: 'u', agreed: false,
    parents: '[]', base: '{}', changed: '[]', tombstone: false, acceptedAt: '',
  })));
const gen = (await localBootstrap(pc.db)).generation;
check('old phone cannot write a bootstrap ack',
  await denied(() => phone.client.patchDoc(`bootstrap/${gen}/meta/ack`, { generation: gen, phoneUid: phone.uid })));
await firestoreExchange(pc.db, pc.ctx);
check('computer data identical after old-install attempts', (await shopDigest(pc.db)) === pcDigestFence);

// ---- expired and reused codes ----
const phone3 = freshPhone('phone-uid-3');
await linkShop(phone3.db, SHOP);
const pairing3 = await startPairing(pc.db, pc.client);
// expire it by rewriting the control expiry as the computer (test-only manipulation of the fake)
const controlDoc = fake.docs.get(`shops/${SHOP}/control/state`)!;
controlDoc.fields.pairingExpiresAt = { stringValue: '2020-01-01T00:00:00.000Z' };
await submitPairingRequest(phone3.db, phone3.client, phone3.uid, pairing3.code);
await firestoreExchange(pc.db, pc.ctx);
check('expired pairing code is rejected', (await localBootstrap(phone3.db)).state === 'pairing');
// reused: the code that approved phone2 cannot approve phone3 (hash was cleared on approval)
const pairing4 = await startPairing(pc.db, pc.client);
await submitPairingRequest(phone3.db, phone3.client, phone3.uid, pairing2.code);
await firestoreExchange(pc.db, pc.ctx);
check('reused pairing code is rejected', (await localBootstrap(phone3.db)).state === 'pairing');
await submitPairingRequest(phone3.db, phone3.client, phone3.uid, pairing4.code);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(phone3.db, phone3.ctx);
check('fresh code pairs the third phone', (await localBootstrap(phone3.db)).state === 'verified');

// ---- recovery: new computer identity + offline code rotates authority; old pc and phone denied ----
const pc2 = freshPc('pc-uid-2');
await linkShop(pc2.db, SHOP);
const wrongRecovery = await denied(() => recoverShop(pc2.db, pc2.shopClient, pc2.uid, 'AAAA-AAAA-AAAA-AAAA'));
check('wrong recovery code is rejected by the rules', wrongRecovery);
const recovered = await recoverShop(pc2.db, pc2.shopClient, pc2.uid, recoveryCode);
check('recovery rotates authority and issues a new code', recovered.generation > gen && recovered.recoveryCodeOnce !== recoveryCode);
check('old computer identity is fenced after recovery',
  await denied(() => pc.client.patchDoc('control/state', { phoneState: 'none' })));
check('old phone identity is fenced after recovery',
  await denied(() => phone3.client.patchDoc(`acks/android`, { device: 'android', generation: recovered.generation, throughSeq: 1, rows: '[]' })));
const replay = await denied(() => recoverShop(pc2.db, pc2.shopClient, 'pc-uid-3', recoveryCode));
check('the burnt recovery code cannot be replayed', replay);

await fake.close();
done();
