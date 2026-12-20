// Run: npx tsx tests/firestore_switch_smoke.ts — there is no transport switch any more.
// Drive is backup only: with no Firebase config, or a config but no signed-in session, the exchange REFUSES
// and says so — it never falls back to Drive packets. With config + session, the Firestore queue runs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { fakeFirestore } from './firestore_fake';
import { fakeAuth } from './auth_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fbswitch-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const o = openDatabase({ path: path.join(tmp, 'db.sqlite'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: caps });
const fake = await fakeFirestore({ enforceRules: true });
const auth = await fakeAuth();
const cfg = { projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url, authBaseUrl: auth.url };
const SHOP = 'shop-uid-1';
const service = (firebase: typeof cfg | null) =>
  new SyncService({ db: o.db, device: 'pc', peer: 'android', firebase: () => firebase });
const session = () => {
  const client = createFirestoreClient(cfg);
  client.setShopId(SHOP);
  client.useToken(SHOP, SHOP);
  return client;
};

let refused = '';
try { await service(null).run(); } catch (e) { refused = (e as Error).message; }
check('with no Firebase config the exchange refuses instead of running Drive', /غير مهيأة/.test(refused), refused);
check('and nothing was written anywhere', fake.docs.size === 0, `${fake.docs.size} docs`);

o.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','01111245387')").run();
refused = '';
try { await service(cfg).run(); } catch (e) { refused = (e as Error).message; }
check('a config with no signed-in session also refuses, and signs nobody in', /غير مربوط بالهاتف|تعريف الحساب/.test(refused), refused);
check('and it put nothing on the queue', ![...fake.docs.keys()].some((k) => k.includes('/changes/')),
  [...fake.docs.keys()].join(','));

const signed = service(cfg);
signed.setQueueSession(session(), SHOP);
const queued = await signed.run();
check('with a config and a signed-in session, the queue runs', queued.sent >= 1, `sent=${queued.sent}`);
check('the change is on the queue as one protocol-2 document',
  [...fake.docs.entries()].some(([k, d]) => k.includes('/changes/pc_') && d.fields.protocol?.integerValue === '2'),
  [...fake.docs.keys()].join(','));
const st = await signed.status();
check('the card shows the bootstrap state and review count', !!st.bootstrap && typeof st.review === 'number',
  JSON.stringify({ bootstrap: st.bootstrap.state, review: st.review }));

await fake.close();
await auth.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
