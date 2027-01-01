/**
 * The ack is the door out of «bootstrapping», and a refused control read does not close it.
 *
 * Why this test exists: on 1 Jan his computer sat in `bootstrapping` for two hours with three unsent rows while the
 * export showed `firestore GET 429 … RESOURCE_EXHAUSTED`. Two things kept it there: the manifest read's `null` meant
 * both «no snapshot» and «could not read», so a refusal sent it to republish the whole snapshot instead of looking for
 * the ack; and `checkBootstrapAck` re-read the control record itself, so the same refusal that started the trouble also
 * closed the door — even though the phone's ack was on the server.
 *
 * What this asserts:
 *   1. a caller that already knows the generation and the phone takes the door, with the control read refused;
 *   2. without that knowledge the door stays shut — the fallback is not a guess;
 *   3. an ack for another generation, or for another phone, is refused even when the control is known.
 *
 * Run from the repo root: npx tsx tests/sync_ack_door_smoke.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { checkBootstrapAck, localBootstrap, type ControlState } from '../backend/src/core/sync/protocol';
import type { FirestoreClient } from '../backend/src/core/sync/firestoreClient';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ackdoor-'));
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(opened.db);
await db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', detail = 'waiting-phone-changes', generation = 7 WHERE id = 1");

const GEN = 7, PHONE = 'phone-uid-1';
const control: ControlState = {
  protocol: 2, generation: GEN, pcUid: 'pc-uid-1', pcInstance: 'pc-inst', phoneUid: PHONE, phoneInstance: 'ph-inst',
  phoneState: 'bootstrapping', pairingCodeHash: '', pairingExpiresAt: '', recoveryHash: '', updatedAt: '',
};
const ackDoc = (generation: number, phoneUid: string): { fields: Record<string, unknown> } => ({ fields: { generation, phoneUid } });

/** A client whose control read is refused with the same 429 his export shows, and whose ack is whatever we say. */
const written: string[] = [];
const client = (ack: { fields: Record<string, unknown> } | null): FirestoreClient => ({
  getDoc: async (p: string) => {
    if (p === 'control/state') throw new Error('read-control: firestore GET 429: {"error":{"code":429,"status":"RESOURCE_EXHAUSTED"}}');
    if (p === `bootstrap/${GEN}/meta/ack`) return ack;
    return null;
  },
  patchDoc: async (p: string) => { written.push(p); return { fields: {} }; },
}) as unknown as FirestoreClient;

// 1) control known + matching ack → the door opens despite the refused read
const opened1 = await checkBootstrapAck(db, client(ackDoc(GEN, PHONE)), control);
check('a known control and a matching ack open the door with the control read refused', opened1 === true, String(opened1));
check('and the computer is verified', (await localBootstrap(db)).state === 'verified');

// 2) no known control → the door stays shut (the fallback is not a guess)
await db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', detail = 'waiting-phone-changes' WHERE id = 1");
const opened2 = await checkBootstrapAck(db, client(ackDoc(GEN, PHONE)));
check('without a known control a refused read keeps the door shut', opened2 === false, String(opened2));
check('and the computer stays in bootstrapping', (await localBootstrap(db)).state === 'bootstrapping');

// 2b) a control rebuilt from local state opens the door but is NEVER written back: it carries invented hashes and
// whichever phone uid this device happens to hold, and writing it is an authorisation change nobody asked for.
await db.run("UPDATE sync_bootstrap SET state = 'bootstrapping', detail = 'waiting-phone-changes' WHERE id = 1");
written.length = 0;
const opened2b = await checkBootstrapAck(db, client(ackDoc(GEN, PHONE)), control, false);
check('a rebuilt control still opens the door', opened2b === true, String(opened2b));
check('but it is not written back to the server', !written.includes('control/state'), written.join(',') || 'nothing written');

// 3) the wrong ack is never accepted, known control or not
const wrongGen = await checkBootstrapAck(db, client(ackDoc(GEN + 1, PHONE)), control);
check('an ack for another generation is refused', wrongGen === false, String(wrongGen));
const wrongPhone = await checkBootstrapAck(db, client(ackDoc(GEN, 'someone-else')), control);
check('an ack from another phone is refused', wrongPhone === false, String(wrongPhone));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
