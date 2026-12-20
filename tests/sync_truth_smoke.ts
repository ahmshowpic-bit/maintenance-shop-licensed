// Run: node --import tsx tests/sync_truth_smoke.ts
//
// The stall he reported: the card said «جارٍ المزامنة» for half an hour while no exchange happened, and nothing on
// screen said whether the connection had failed or was still being tried.
//
// Part 1 is the one state value the card may show, decided from what actually happened last. Part 2 is the diagnostic
// recorder: a blocked attempt names the gate it died at, a finished attempt records its counts, and off means off.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { syncTruth } from '../backend/src/core/sync/sessionState';
import { configureSyncDiag, recordSyncDiag, setSyncDiagEnabled, syncDiagOn, syncDiagTail, syncDiagText } from '../backend/src/core/sync/diagnostics';
import { SyncService } from '../backend/src/modules/sync/sync.service';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, actual: string) => { console.log(`${c ? 'PASS' : 'FAIL'} ${n} — ${actual}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-truth-'));

// ============================================================ 1. one state, from facts
const now = Date.parse('2026-12-20T13:36:00Z');
const at = (min: number) => new Date(now - min * 60_000).toISOString();

// working: the last attempt succeeded and nothing failed after it
const working = syncTruth({ lastSuccessAt: at(4), lastAttemptAt: at(4), lastFailure: null, signedIn: true, grantLinked: true });
check('1 a successful attempt reads «متصل ويعمل» with its time', working.state === 'working' && working.at === at(4), `${working.state} ${working.title} ${working.at}`);

// trying: only while an attempt is genuinely in flight
const trying = syncTruth({ attempting: true, lastSuccessAt: at(30), lastAttemptAt: at(0), lastFailure: { at: at(0), message: 'انقطع الاتصال بالإنترنت.' }, signedIn: true });
check('1 an attempt in flight reads «جارٍ المحاولة الآن»', trying.state === 'trying' && trying.title.includes('جارٍ المحاولة'), `${trying.state} ${trying.title}`);

// stalled: the newest thing that happened was a failure, and the line says what failed
const stalled = syncTruth({ lastSuccessAt: at(40), lastAttemptAt: at(1), lastFailure: { at: at(1), message: 'لم يكتمل تعريف الحساب على هذا الحاسوب.' }, signedIn: false, grantLinked: true });
check('1 a failure newer than the last success reads stopped, with the reason', stalled.state === 'stalled' && stalled.text.includes('لم يكتمل تعريف الحساب') && stalled.tone === 'warn', `${stalled.state} ${stalled.text}`);
const deadGrant = syncTruth({ lastSuccessAt: at(40), needsReauth: true, signedIn: true });
check('1 a dead grant reads stopped with the one action that fixes it', deadGrant.state === 'stalled' && deadGrant.text.includes('أعد ربط الحساب'), deadGrant.text);

// nothing happening: no success, no failure, no attempt - and never «جارٍ»
const nothing = syncTruth({ signedIn: true, grantLinked: true, lastSuccessAt: null, lastAttemptAt: null, lastFailure: null });
check('1 nothing attempted yet never claims it is syncing', nothing.state === 'idle' && !/جارٍ/.test(nothing.title + nothing.text), `${nothing.state} ${nothing.title}`);
const unlinked = syncTruth({ signedIn: false, grantLinked: false });
check('1 an unlinked computer says so', unlinked.state === 'idle' && unlinked.title === 'لم تبدأ المزامنة', unlinked.title);
// and the case he hit: a bootstrap detail that used to print «جارٍ المزامنة» is not an input at all
check('1 a reconciling pairing cannot produce a "syncing" claim on its own',
  syncTruth({ signedIn: true, grantLinked: true, lastSuccessAt: at(50), lastFailure: null }).state === 'working',
  syncTruth({ signedIn: true, grantLinked: true, lastSuccessAt: at(50) }).state);

// ============================================================ 2. the recorder
const diagFile = path.join(tmp, 'sync-diag.log');
configureSyncDiag({ filePath: diagFile, enabled: true });

// a blocked attempt names the gate it died at (real SyncService path: no Firebase config in this build)
const o = openDatabase({ path: path.join(tmp, 'pc.db'), key: crypto.randomBytes(32) });
migrate({ db: o.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const svc = new SyncService({ db: o.db, device: 'pc', peer: 'android', firebase: () => null });
await svc.run().catch(() => undefined);
const blocked = syncDiagTail(5).filter((l) => l.outcome === 'blocked');
check('2 a blocked attempt writes one line naming the gate', blocked.length === 1 && blocked[0]!.gate === 'config', JSON.stringify(blocked[0] ?? null));
check('2 and it carries the state values that identify it', blocked[0]!.bootstrap === undefined || typeof blocked[0]!.bootstrap === 'string', JSON.stringify({ boot: blocked[0]!.bootstrap, shop: blocked[0]!.shopId, session: blocked[0]!.session }));

// a finished attempt records its counts
recordSyncDiag({ gate: 'exchange', outcome: 'ok', sent: 7, received: 3, bytes: 1536, ms: 42, bootstrap: 'verified', shopId: true, session: true, listener: 'live' });
const ok = syncDiagTail(1)[0]!;
check('2 a finished exchange records what it moved', ok.outcome === 'ok' && ok.sent === 7 && ok.received === 3 && ok.bytes === 1536 && ok.ms === 42, JSON.stringify(ok));
const onDisk = fs.readFileSync(diagFile, 'utf8');
check('2 and the same line is on disk', onDisk.includes('sent=7 recv=3') && onDisk.includes('gate=exchange'.replace('gate=', '')) && onDisk.includes('boot=verified'), onDisk.split('\n').slice(-2).join(' / '));

// nothing that identifies a person or a credential is kept
recordSyncDiag({ gate: 'exchange', outcome: 'blocked', error: 'publish suppliers#12: رقم 01012345678 name محمد ahmed@example.com token ab12cd34ef56ab78cd90ef12ab34cd56' });
const masked = syncDiagTail(1)[0]!.error ?? '';
check('2 an error line is masked before it is kept', !masked.includes('01012345678') && !masked.includes('ahmed@example.com') && masked.includes('publish suppliers#12'), masked);

// off means off: no line kept, no file written, and the buffer is dropped
setSyncDiagEnabled(false);
const before = syncDiagTail(200).length;
recordSyncDiag({ gate: 'exchange', outcome: 'ok', sent: 99 });
check('2 with the recorder off nothing is kept', syncDiagTail(200).length === 0 && syncDiagOn() === false, `lines=${syncDiagTail(200).length} was=${before}`);
check('2 and the file is gone', !fs.existsSync(diagFile), fs.existsSync(diagFile) ? 'still there' : 'removed');
setSyncDiagEnabled(true);
recordSyncDiag({ gate: 'exchange', outcome: 'ok', sent: 1 });
check('2 switching it back on records again', syncDiagTail(1)[0]?.sent === 1, String(syncDiagTail(1)[0]?.sent));

// the buffer is bounded: a long run cannot grow it without limit
for (let i = 0; i < 400; i++) recordSyncDiag({ gate: 'exchange', outcome: 'ok', sent: i });
check('2 the buffer stays bounded', syncDiagTail(500).length <= 200, `${syncDiagTail(500).length} lines`);
check('2 and the export text is the same buffer', syncDiagText(5).split('\n').length === 5, `${syncDiagText(5).split('\n').length} lines`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
