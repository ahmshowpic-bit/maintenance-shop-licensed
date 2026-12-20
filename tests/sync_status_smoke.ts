// Run: npx tsx tests/sync_status_smoke.ts — what the sync card is told about the exchange at start.
// A start where the Google link could not be read used to do nothing at all, so the card showed neither success
// nor failure. Now the refusal/skip is recorded and every run leaves a result behind. Drive is backup only:
// an unlinked exchange refuses, it does not fall back to packets.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { createFirestoreClient } from '../backend/src/core/sync/firestoreClient';
import { fakeFirestore } from './firestore_fake';
import { fakeAuth } from './auth_fake';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-status-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const o = openDatabase({ path: path.join(tmp, 'pc.db'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: caps });
const fake = await fakeFirestore({ enforceRules: true });
const auth = await fakeAuth();
const cfg = { projectId: 'demo-shop', apiKey: 'unused', baseUrl: fake.url, authBaseUrl: auth.url };
const SHOP = 'shop-uid-1';
const signedService = (config: typeof cfg) => {
  const svc = new SyncService({ db: o.db, device: 'pc', peer: 'android', firebase: () => config });
  const client = createFirestoreClient(config);
  client.setShopId(SHOP);
  client.useToken(SHOP, SHOP);
  svc.setQueueSession(client, SHOP);
  return svc;
};

// ---- 1. before anything happens the card has nothing to say
const unlinked = new SyncService({ db: o.db, device: 'pc', peer: 'android', firebase: () => null });
const s0 = await unlinked.status();
check('a fresh session has no last run and no problem', s0.last === null && s0.problem === null,
  JSON.stringify({ last: s0.last, problem: s0.problem }));
check('and it reports pairing/bootstrap and review state', !!s0.bootstrap && typeof s0.review === 'number');

// ---- 2. no readable link: the run refuses (no Drive fallback), and the refusal is recorded
let refused = '';
try { await unlinked.run(); } catch (e) { refused = (e as Error).message; }
check('with no readable link the exchange refuses instead of pretending', /غير مهيأة|غير مربوط بالهاتف|تعريف الحساب/.test(refused), refused);
const s1 = await unlinked.status();
check('the refusal is kept as an error the card can show', s1.problem?.kind === 'error' && s1.last === null,
  JSON.stringify(s1.problem));

// ---- 3. the skip the program records when the token is null at start
unlinked.noteSkipped('المزامنة ماتعملتش: حساب Google مش مقروء. اربط الحساب من كارت النسخ الاحتياطي.');
const s2 = await unlinked.status();
check('a skipped start is recorded, not silent', s2.problem?.kind === 'skipped' && s2.problem.message.includes('حساب Google'),
  JSON.stringify(s2.problem));
check('a skip carries a time', typeof s2.problem?.at === 'string' && !Number.isNaN(Date.parse(s2.problem.at)), s2.problem?.at ?? '');

// ---- 4. a real exchange leaves a result behind, and clears the old warning
o.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','0100')").run();
const svc = signedService(cfg);
svc.noteSkipped('المزامنة ماتعملتش: حساب Google مش مقروء.');
const before = Date.now();
const r = await svc.run();
const s3 = await svc.status();
check('a finished exchange is recorded with its counts', s3.last !== null && s3.last.sent === r.sent && s3.last.received === r.received,
  JSON.stringify(s3.last));
check('the recorded run has a real time', s3.last !== null && Date.parse(s3.last.at) >= before - 1000, s3.last?.at ?? '');
check('the exchange actually carried the new row', r.sent >= 1, `sent ${r.sent}`);
check('a good exchange clears the earlier warning', s3.problem === null, JSON.stringify(s3.problem));
check('the card gets the pending count it shows next to the run', s3.last?.pending === s3.pending,
  `last.pending ${s3.last?.pending} vs status.pending ${s3.pending}`);

// ---- 5. a failing exchange keeps its reason and does not invent a last run
const failing = signedService({ ...cfg, baseUrl: 'http://127.0.0.1:9' });
let why = '';
try { await failing.run(); } catch (e) { why = (e as Error).message; }
const s4 = await failing.status();
// a single transient offline failure (startup fetch_failed) is retried silently by the tick,
// not flashed on the card; a streak of them surfaces as a problem
check('first transient offline failure is not flashed on the card', s4.problem === null && why !== '',
  `${s4.problem?.message} / ${why.slice(0, 60)}`);
for (let i = 0; i < 3; i++) { try { await failing.run(); } catch { /* expected */ } }
const s4b = await failing.status();
check('repeated offline failures surface a problem for the card', s4b.problem?.kind === 'error',
  `${s4b.problem?.message}`);
check('a failure does not invent a last run that never happened', s4.last === null, JSON.stringify(s4.last));

// ---- 6. and a later good run clears it again
await svc.run();
const s5 = await svc.status();
check('the service recovers: a good run clears the warning and updates the time',
  s5.problem === null && s5.last !== null && Date.parse(s5.last.at) >= Date.parse(s3.last!.at),
  `${s5.last?.at} >= ${s3.last!.at}`);

await fake.close();
await auth.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
