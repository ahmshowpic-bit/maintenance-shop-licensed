// Run: npx tsx tests/firestore_switch_smoke.ts — the transport is chosen by the injected config, not by a flag in the code.
// With no Firebase config the Drive path runs exactly as today; with one that carries the shop account, the queue runs and
// nothing touches Drive.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { SyncService } from '../backend/src/modules/sync/sync.service';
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
const service = (firebase: { projectId: string; apiKey: string; baseUrl?: string; email?: string; password?: string } | null) =>
  new SyncService({ db: o.db, device: 'pc', peer: 'phone', drive: () => drive, firebase: () => firebase });

const noConfig = await service(null).run();
check('with no Firebase config the Drive path is the one that runs', driveCalls > 0 && noConfig.sent === 0, `driveCalls=${driveCalls}`);

const before = driveCalls;
o.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','01111245387')").run();
const queued = await service({ projectId: 'demo', apiKey: 'k', baseUrl: fake.url, email: 'shop@example.test', password: 'pw' }).run();
check('with a config that carries the shop account, the queue runs instead', queued.sent >= 1, `sent=${queued.sent}`);
check('and Drive is not touched at all', driveCalls === before, `driveCalls ${before} -> ${driveCalls}`);
check('the change is on the queue as one document', [...fake.docs.keys()].some((k) => k.includes('/changes/pc_')), [...fake.docs.keys()].join(','));

await fake.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
