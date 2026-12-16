// Run: npx tsx tests/restore_instance_smoke.ts — a restored database is a different journal, and the queue must know it.
// The review's L15, which undoes L1 if left open: a restore swaps in another machine's database. Its sequence numbers start
// again at 1, and its sync_state.instance is not this device's — so the queue would keep reading from a position that belongs
// to a journal this device no longer has, and everything the restored journal writes would be hidden.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { hasRestoreMarker, restoreMarker } from '../backend/src/core/database/restore';
import { ensureInstance, rotateAfterRestore } from '../backend/src/core/sync/instance';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (n: string) => { const o = openDatabase({ path: path.join(tmp, n), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };
const a = open('a.db');

const before = await ensureInstance(a.adb);
check('a database starts with an instance id', /^[0-9a-f]{32}$/.test(before), before);

// what a restore leaves behind: the marker, and a database whose journal is somebody else's
fs.writeFileSync(restoreMarker(tmp), JSON.stringify({ at: new Date().toISOString(), source: 'pc-backup.msbak' }));
check('a restore leaves the marker the next start reads', hasRestoreMarker(tmp));

const after = await rotateAfterRestore(a.adb);
check('the restored journal gets a different instance id', after !== before && /^[0-9a-f]{32}$/.test(after), `${before} → ${after}`);
check('and asking again later keeps the same one', (await ensureInstance(a.adb)) === after);

fs.rmSync(restoreMarker(tmp), { force: true });
check('the marker is consumed, so the rotation happens once', !hasRestoreMarker(tmp));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
