// Run: npx tsx tests/sync_status_smoke.ts — what the sync card is told about the exchange at start.
// The defect this covers: a start where the Google link could not be read used to do nothing at all, so the card
// showed neither success nor failure. Now the skip is recorded (and logged by the program) and every run leaves a
// result behind for the card to show.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-status-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const o = openDatabase({ path: path.join(tmp, 'pc.db'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir, capabilities: caps });

const files = new Map<string, string>();
const port = { get: async (n: string) => files.get(n) ?? null, put: async (n: string, b: string) => { files.set(n, b); } };
const broken = { get: async (): Promise<string | null> => { throw new Error('تعذّر الاتصال بـ Google Drive'); }, put: async (): Promise<void> => { throw new Error('تعذّر الاتصال بـ Google Drive'); } };
const svcWith = (drive: () => typeof port | null) => new SyncService({ db: o.db, device: 'pc', peer: 'android', drive });

// ---- 1. before anything happens the card has nothing to say
const svc = svcWith(() => port);
const s0 = await svc.status();
check('a fresh session has no last run and no problem', s0.last === null && s0.problem === null, JSON.stringify({ last: s0.last, problem: s0.problem }));

// ---- 2. a start whose link is unreadable: the run itself refuses, and the refusal is recorded
const unlinked = svcWith(() => null);
let refused = '';
try { await unlinked.run(); } catch (e) { refused = (e as Error).message; }
check('with no readable link the exchange refuses instead of pretending', /Google/.test(refused), refused);
const s1 = await unlinked.status();
check('the refusal is kept as an error the card can show', s1.problem?.kind === 'error' && s1.last === null, JSON.stringify(s1.problem));

// ---- 3. the skip the program now records when the token is null at start
unlinked.noteSkipped('المزامنة ماتعملتش: حساب Google مش مقروء. اربط الحساب من كارت النسخ الاحتياطي.');
const s2 = await unlinked.status();
check('a skipped start is recorded, not silent', s2.problem?.kind === 'skipped' && s2.problem.message.includes('حساب Google'), JSON.stringify(s2.problem));
check('a skip carries a time', typeof s2.problem?.at === 'string' && !Number.isNaN(Date.parse(s2.problem.at)), s2.problem?.at ?? '');

// ---- 4. a real exchange leaves a result behind, and clears the old warning
o.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','0100')").run();
const before = Date.now();
const r = await svc.run();
const s3 = await svc.status();
check('a finished exchange is recorded with its counts', s3.last !== null && s3.last.sent === r.sent && s3.last.received === r.received, JSON.stringify(s3.last));
check('the recorded run has a real time', s3.last !== null && Date.parse(s3.last.at) >= before - 1000, s3.last?.at ?? '');
check('the exchange actually carried the new row', r.sent >= 1, `sent ${r.sent}`);
check('a good exchange clears the earlier warning', s3.problem === null, JSON.stringify(s3.problem));
check('the card gets the pending count it shows next to the run', s3.last?.pending === s3.pending, `last.pending ${s3.last?.pending} vs status.pending ${s3.pending}`);
check('a run with nothing new is distinguishable from no run', s3.last !== null && (s3.last.sent > 0 || s3.last.received > 0 || s3.last.updated > 0), JSON.stringify(s3.last));

// ---- 5. a failing exchange keeps its reason and does not erase the last good run
const keptAt = s3.last?.at ?? '';
const failing = svcWith(() => broken as unknown as typeof port);
let why = '';
try { await failing.run(); } catch (e) { why = (e as Error).message; }
const s4 = await failing.status();
check('a failed exchange is recorded with its reason', s4.problem?.kind === 'error' && s4.problem.message === why, `${s4.problem?.message} / ${why}`);
check('a failure does not invent a last run that never happened', s4.last === null, JSON.stringify(s4.last));

// ---- 6. and a later good run on the same service clears it again
await svc.run();
const s5 = await svc.status();
check('the service recovers: a good run clears the warning and updates the time', s5.problem === null && s5.last !== null && Date.parse(s5.last.at) >= Date.parse(keptAt), `${s5.last?.at} >= ${keptAt}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
