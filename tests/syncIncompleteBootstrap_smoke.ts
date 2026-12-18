// Run: npx tsx tests/syncIncompleteBootstrap_smoke.ts
import assert from 'node:assert/strict';
import { makeWorld, claim, count, SHOP } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { downloadBootstrap, linkShop, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';
import { shopDigest } from '../backend/src/core/sync/canonical';

let n = 0; const t = (s: string) => { n++; console.log(`  ✓ ${s}`); };
const { fake, pc, phone, freshPhone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل حالي','01000000009')");
let pairing = await startPairing(pc.db, pc.client);
await linkShop(phone.db, SHOP);
await submitPairingRequest(phone.db, phone.client, phone.uid, pairing.code);
await firestoreExchange(pc.db, pc.ctx);
const gen = (await localBootstrap(pc.db)).generation;
fake.docs.set(`shops/${SHOP}/bootstrap/${gen - 1}`, { fields: { generation: gen - 1, ready: true, chunks: '[]', tables: '{}', cutoffSeq: 0, pcInstance: 'old', phoneInstance: 'old', createdAt: '2026-01-01T00:00:00.000Z' } });
await phone.db.run('UPDATE sync_bootstrap SET generation = ? WHERE id = 1', gen - 1);
const reconciled = await firestoreExchange(phone.db, phone.ctx);
assert.equal(reconciled.state, 'verified');
assert.equal(await count(phone.db, "SELECT COUNT(*) AS n FROM customers WHERE name = 'عميل حالي'"), 1);
t('stale generation ignored; only current generation applied and verified');
assert.equal(await shopDigest(phone.db), await shopDigest(pc.db));
t('record-level digests match PC after complete transfer');

// Missing chunk: never complete; restoring it auto-resumes to verified.
const phone2 = freshPhone('phone-uid-2');
pairing = await startPairing(pc.db, pc.client);
await linkShop(phone2.db, SHOP);
await submitPairingRequest(phone2.db, phone2.client, phone2.uid, pairing.code);
await firestoreExchange(pc.db, pc.ctx);
const gen2 = (await localBootstrap(pc.db)).generation;
const chunkKeys = [...fake.docs.keys()].filter((k) => k.includes(`/bootstrap/${gen2}/chunks/`));
assert.ok(chunkKeys.length > 0);
const saved = fake.docs.get(chunkKeys[0]!)!;
fake.docs.delete(chunkKeys[0]!);
let progress = await firestoreExchange(phone2.db, phone2.ctx);
assert.notEqual(progress.state, 'verified');
assert.equal((await localBootstrap(phone2.db)).state, 'bootstrapping');
t('missing chunk: transfer stays incomplete/bootstrapping, never presented as done');
fake.docs.set(chunkKeys[0]!, saved);
progress = await firestoreExchange(phone2.db, phone2.ctx);
assert.equal(progress.state, 'verified');
t('chunk restored: auto-resume completes and verifies with no owner action');

// Count match, value mismatch: digest catches it, auto clean restart, then verified.
const phone3 = freshPhone('phone-uid-3');
pairing = await startPairing(pc.db, pc.client);
await linkShop(phone3.db, SHOP);
await submitPairingRequest(phone3.db, phone3.client, phone3.uid, pairing.code);
await firestoreExchange(pc.db, pc.ctx);
progress = await firestoreExchange(phone3.db, phone3.ctx);
await phone3.db.run("UPDATE customers SET name = 'قيمة قديمة' WHERE phone = '01000000009'");
await phone3.db.run("UPDATE sync_bootstrap SET state = 'bootstrapping' WHERE id = 1");
progress = await downloadBootstrap(phone3.db, phone3.client, phone3.uid);
assert.equal(progress.state, 'bootstrapping');
assert.equal(progress.detail, 'auto-restart');
t('count match but value mismatch: not verified; automatic clean restart');
progress = await downloadBootstrap(phone3.db, phone3.client, phone3.uid);
assert.equal(progress.state, 'verified');
assert.equal(await shopDigest(phone3.db), await shopDigest(pc.db));
t('after auto-restart, record-level digests match PC exactly');

await fake.close();
console.log(`\n${n} passed, 0 failed`);
