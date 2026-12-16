// Run: npx tsx tests/firestore_switch_smoke.ts — the transport is chosen by the injected config, not by a flag in the code.
// With no Firebase config the Drive path runs exactly as today; with a config AND a signed-in session the queue runs and
// nothing touches Drive. With a config and no session it still runs Drive: a config can no longer sign a build in by itself,
// because the shop account and password it used to carry are gone.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { fakeFirestore } from './firestore_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fbswitch-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const o = openDatabase({ path: path.join(tmp, 'db.sqlite'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir, capabilities: caps });
const fake = await fakeFirestore();

let driveCalls = 0;
const drive = { get: async () => { driveCalls++; return null; }, put: async () => { driveCalls++; } };
const service = (firebase: { projectId: string; apiKey: string; baseUrl?: string } | null) =>
  new SyncService({ db: o.db, device: 'pc', peer: 'phone', drive: () => drive, firebase: () => firebase });
/** the sign-in screen's client: a token from the Google consent, and the only way into the queue */
const session = () => {
  const client = createFirestoreClient({ projectId: 'demo', apiKey: 'k', baseUrl: fake.url });
  client.useToken('owner', 'emulator-shop');
  return client;
};

const noConfig = await service(null).run();
check('with no Firebase config the Drive path is the one that runs', driveCalls > 0 && noConfig.sent === 0, `driveCalls=${driveCalls}`);

// a config on its own signs nothing in: the queue has no way to run without the session, so Drive carries the exchange
const before = driveCalls;
o.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','01111245387')").run();
const noSession = await service({ projectId: 'demo', apiKey: 'k', baseUrl: fake.url }).run();
check('a config with no signed-in session runs Drive, and signs nobody in', driveCalls > before, `driveCalls ${before} -> ${driveCalls}, drive sent=${noSession.sent}`);
check('and it put nothing on the queue', ![...fake.docs.keys()].some((k) => k.includes('/changes/pc_')), [...fake.docs.keys()].join(','));

// with the session, the queue runs and Drive is left alone
const beforeQueue = driveCalls;
const signed = service({ projectId: 'demo', apiKey: 'k', baseUrl: fake.url });
signed.setQueueSession(session(), 'owner');
const queued = await signed.run();
check('with a config and a signed-in session, the queue runs', queued.sent >= 1, `sent=${queued.sent}`);
check('and Drive is not touched at all', driveCalls === beforeQueue, `driveCalls ${beforeQueue} -> ${driveCalls}`);
check('the change is on the queue as one document', [...fake.docs.keys()].some((k) => k.includes('/changes/pc_')), [...fake.docs.keys()].join(','));

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
