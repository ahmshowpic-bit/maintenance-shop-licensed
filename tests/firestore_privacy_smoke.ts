// Run: npx tsx tests/firestore_privacy_smoke.ts — what must never leave the device (protocol 2).
// The journal records every local row, including the ones the shop never shares. Publishing unfiltered would put
// a technician's pin_hash in the shop's queue. Only shared tables travel; and an unverified phone publishes
// nothing at all (send gate), whatever its journal holds.
import { makeWorld, claim, pairAndBootstrap, checker } from './protocol_harness';
import { publishPending } from '../backend/src/core/sync/firestore';
import { localBootstrap } from '../backend/src/core/sync/protocol';

const { check, done } = checker();
const { fake, pc, phone, freshPhone } = await makeWorld();
await claim(pc);
await pairAndBootstrap(pc, phone);

await pc.db.run("INSERT INTO customers (name, phone) VALUES ('محمد','01000000011')");
await pc.db.run("INSERT INTO technicians (name, pin_hash) VALUES ('فني','HASHED-PIN-VALUE')");
await pc.db.run("INSERT OR REPLACE INTO settings (key, value) VALUES ('shop_name','محل أحمد')");

const generation = (await localBootstrap(pc.db)).generation;
const sent = await publishPending(pc.db, pc.ctx, generation);
const payload = [...fake.docs.values()].map((d) => JSON.stringify(d.fields)).join('\n');
check('the shared row travels', sent >= 1 && payload.includes('محمد'), `sent=${sent}`);
check('a technician row never leaves the device, so no pin hash is on the queue',
  !payload.includes('HASHED-PIN-VALUE') && !payload.includes('technicians'), [...fake.docs.keys()].join(','));
check('a local setting never leaves the device', !payload.includes('محل أحمد'));
const pendingLeft = (await pc.db.get<{ n: number }>(
  "SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL AND tbl = 'customers'"))?.n ?? -1;
check('the shared row is marked sent', pendingLeft === 0, `customers pending=${pendingLeft}`);

// send gate: a fresh, unverified phone publishes nothing, even with journal entries of its own
const stranger = freshPhone('phone-uid-stranger');
await stranger.db.run("INSERT INTO customers (name, phone) VALUES ('عميل غريب','01000000099')");
const gated = await publishPending(stranger.db, stranger.ctx, generation);
check('an unverified phone publishes nothing (read-only until bootstrap verifies)',
  gated === 0 && ![...fake.docs.values()].some((d) => JSON.stringify(d.fields).includes('عميل غريب')), `sent=${gated}`);

await fake.close();
done();
