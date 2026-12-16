// Run: npx tsx tests/firestore_privacy_smoke.ts — what must never leave the device.
// The journal records every local row, including the ones the shop never shares. Publishing the journal unfiltered put a
// technician's pin_hash in the shop's queue. This proves only the shared tables travel, and that a technician row does not.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { publishPending } from '../backend/src/core/sync/firestore';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fbprivacy-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const o = openDatabase({ path: path.join(tmp, 'db.sqlite'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: caps });
const db = new NodeADb(o.db);
const fake = await fakeFirestore();
const client = createFirestoreClient({ projectId: 'demo', apiKey: 'k', baseUrl: fake.url });
await client.useToken('owner', 'emulator-shop');

o.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','01111245387')").run();
o.db.prepare("INSERT INTO technicians (name, pin_hash) VALUES ('فني','HASHED-PIN-VALUE')").run();
o.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('shop_name','محل أحمد')").run();

const sent = await publishPending(db, client, 'pc');
const payload = [...fake.docs.values()].map((d) => JSON.stringify(d.fields)).join('\n');
check('the shared row travels', payload.includes('محمد'), `sent=${sent}`);
check('a technician row never leaves the device, so no pin hash is on the queue', !payload.includes('HASHED-PIN-VALUE') && !payload.includes('technicians'), [...fake.docs.keys()].join(','));
check('a local setting never leaves the device', !payload.includes('محل أحمد'), [...fake.docs.keys()].join(','));
const pendingLeft = (o.db.prepare("SELECT COUNT(*) AS n FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL AND tbl = 'customers'").get() as { n: number }).n;
check('the shared row is marked sent and the local ones are left alone', pendingLeft === 0, `customers pending=${pendingLeft}`);

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
