// Run: npx tsx tests/sync_instance_smoke.ts — journal identity and fencing (protocol 2).
// Sequence numbers restart whenever a database is replaced. Protocol 2 answers that with identity, not just a
// per-instance cursor: the control record names ONE phone identity + instance and ONE computer identity +
// instance. A fresh phone installation is read-only and publishes nothing until it pairs with a code; the old
// installation's journal is fenced/ignored; a rotated computer instance starts a new epoch and the phone must
// pair again rather than read a journal whose numbers no longer mean what its cursor thinks.
import { makeWorld, claim, pairAndBootstrap, count, checker, SHOP } from './protocol_harness';
import { firestoreExchange, publishPending } from '../backend/src/core/sync/firestore';
import { linkShop, localBootstrap, startPairing, submitPairingRequest } from '../backend/src/core/sync/protocol';
import { rotateInstance } from '../backend/src/core/sync/instance';

const { check, done } = checker();
const { fake, pc, phone, freshPhone } = await makeWorld();
await claim(pc);
await pc.db.run("INSERT INTO categories (name) VALUES ('اكسسوار')");
await pairAndBootstrap(pc, phone);
check('the paired phone holds the computer category',
  (await count(phone.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'اكسسوار'")) === 1);
await phone.db.run("INSERT INTO categories (name) VALUES ('بطاريات')");
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('and what the phone wrote reaches the computer',
  (await count(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'بطاريات'")) === 1);

// a fresh install: new identity, sequence back at 1 — it publishes nothing and the computer ignores it
const phGate = freshPhone('phone-uid-gate');
await linkShop(phGate.db, SHOP);
await phGate.db.run("INSERT INTO categories (name) VALUES ('شواحن')");
const gated = await publishPending(phGate.db, phGate.ctx, 1);
const exchange = await firestoreExchange(phGate.db, phGate.ctx);
const ph2 = freshPhone('phone-uid-fresh');
await linkShop(ph2.db, SHOP);
await firestoreExchange(pc.db, pc.ctx);
check('a fresh install publishes nothing before pairing (send gate)', gated === 0 && exchange.sent === 0,
  `gated=${gated} sent=${exchange.sent} state=${exchange.state}`);
check("and its rows do not reach the computer", (await count(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'شواحن'")) === 0);

// pairing the fresh install fences the old phone: its journal is ignored from then on
const { code } = await startPairing(pc.db, pc.client);
await submitPairingRequest(ph2.db, ph2.client, ph2.uid, code);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(ph2.db, ph2.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('the fresh install pairs and verifies', (await localBootstrap(ph2.db)).state === 'verified');
check('it received the shop through the bootstrap',
  (await count(ph2.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'بطاريات'")) === 1);
await phone.db.run("INSERT INTO categories (name) VALUES ('من التثبيت القديم')");
const oldExchange = await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('the old installation is fenced and its journal ignored',
  oldExchange.state === 'fenced'
  && (await count(pc.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'من التثبيت القديم'")) === 0,
  `state=${oldExchange.state}`);

// a rotated computer journal (restore): new epoch, phone fenced until it pairs again — never a silent misread
await rotateInstance(pc.db);
await pc.db.run("INSERT INTO categories (name) VALUES ('بعد الاستعادة')");
await firestoreExchange(pc.db, pc.ctx);
const ph2Exchange = await firestoreExchange(ph2.db, ph2.ctx);
check('a rotated computer instance fences the phone instead of misreading its cursor',
  ph2Exchange.state === 'fenced', `state=${ph2Exchange.state}`);
// Re-bootstrap into a phone that already holds shop data is refused (phone-has-data): pairing is for an empty
// phone, and the computer snapshot must never silently overwrite a phone's own copy. A fresh phone pairs instead.
const pairing = await startPairing(pc.db, pc.client);
await submitPairingRequest(ph2.db, ph2.client, ph2.uid, pairing.code);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(ph2.db, ph2.ctx);
check('re-bootstrap into a non-empty phone is refused, not overwritten',
  (await localBootstrap(ph2.db)).state === 'verify-failed'
  && (await localBootstrap(ph2.db)).detail === 'phone-has-data',
  `state=${(await localBootstrap(ph2.db)).state} detail=${(await localBootstrap(ph2.db)).detail}`);
const ph3 = freshPhone('phone-uid-after-restore');
await linkShop(ph3.db, SHOP);
const pairing3 = await startPairing(pc.db, pc.client);
await submitPairingRequest(ph3.db, ph3.client, ph3.uid, pairing3.code);
await firestoreExchange(pc.db, pc.ctx);
await firestoreExchange(ph3.db, ph3.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('a fresh phone pairs after the restore and brings the new row',
  (await localBootstrap(ph3.db)).state === 'verified'
  && (await count(ph3.db, "SELECT COUNT(*) AS n FROM categories WHERE name = 'بعد الاستعادة'")) === 1,
  `state=${(await localBootstrap(ph3.db)).state}`);
check('nothing duplicated through all of it',
  (await count(ph3.db, 'SELECT COUNT(*) AS n FROM categories')) ===
  (await count(ph3.db, 'SELECT COUNT(DISTINCT name) AS n FROM categories')));

await fake.close();
done();
