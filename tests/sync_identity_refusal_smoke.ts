/**
 * A refused write is named for what it is — an identity the server does not recognise — and the app stops hammering.
 *
 * Why this test exists: on 1 Jan the computer could read everything and write nothing. `publish repairs … 403
 * PERMISSION_DENIED` on every attempt, and the pass died on the same refusal writing its own digest. The cause is
 * `deviceAuth.ts`: when the refresh token is gone it mints a NEW anonymous identity, and the control record still names
 * the old one, so `request.auth.uid != control.pcUid` refuses every write for ever. Nothing said so, and every ten
 * seconds it tried again with the same identity.
 *
 * What this asserts:
 *   1. the five identity situations are told apart from what the device holds — including the one that matters most,
 *      «that is another computer», which must never be treated as ours;
 *   2. each situation has a sentence in his words, with no uids in it;
 *   3. a delivery and a successful exchange are recorded under different keys, and the live listener writes the delivery
 *      one — so a card can no longer show a green sync time for a device that cannot write.
 *
 * Run from the repo root: npx tsx tests/sync_identity_refusal_smoke.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { identityBranch, identitySentence } from '../backend/src/core/sync/identityVerdict';
import { LAST_DELIVERY_KEY, LAST_EXCHANGE_KEY, recordLastDelivery, recordLastExchange } from '../backend/src/core/sync/protocol';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = ''): void => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };

const ME = 'device-uid-now', OLD = 'device-uid-before', SHOP = 'shop-uid-1';

// 1) the five situations
check('the control names us: match', identityBranch({ controlPcUid: ME, deviceUid: ME, previousUid: OLD, shopUid: SHOP }) === 'match');
check('the control names nobody: claimable', identityBranch({ controlPcUid: '', deviceUid: ME, previousUid: OLD, shopUid: SHOP }) === 'claimable');
check('the control names the shop account: claimable', identityBranch({ controlPcUid: SHOP, deviceUid: ME, previousUid: OLD, shopUid: SHOP }) === 'claimable');
check('the control names the identity we used to have: rotated, and we can prove it was ours',
  identityBranch({ controlPcUid: OLD, deviceUid: ME, previousUid: OLD, shopUid: SHOP }) === 'rotated');
check('the control names another device: never treated as ours',
  identityBranch({ controlPcUid: 'someone-else', deviceUid: ME, previousUid: OLD, shopUid: SHOP }) === 'another-device');
check('an unreadable control is not a guess', identityBranch({ controlPcUid: null, deviceUid: ME, previousUid: OLD, shopUid: SHOP }) === 'unknown');

// 2) the sentences: his words, no uids, no jargon
for (const b of ['match', 'claimable', 'rotated', 'another-device', 'unknown'] as const) {
  const sentence = identitySentence(b);
  check(`the sentence for ${b} names no uid`, !sentence.includes(ME) && !sentence.includes(OLD) && !sentence.includes(SHOP), sentence.slice(0, 60));
  check(`the sentence for ${b} is Arabic and short`, /[\u0600-\u06FF]/.test(sentence) && sentence.length < 200);
}
check('the rotated sentence says his data is untouched', /مفيش حاجة هتتمسح|زي ما هي/.test(identitySentence('rotated')));

// 3) a delivery is not an exchange
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-'));
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: { sqliteVersion: '3.50', fts5: true, fts5Trigram: true } });
const db = new NodeADb(opened.db);
await recordLastExchange(db, '2027-01-01T10:00:00.000Z');
await recordLastDelivery(db, '2027-01-01T15:16:11.632Z');
const read = async (k: string): Promise<string | null> => (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', k))?.value ?? null;
check('a successful exchange is recorded under its own key', (await read(LAST_EXCHANGE_KEY)) === '2027-01-01T10:00:00.000Z');
check('a delivery is recorded under a different key', (await read(LAST_DELIVERY_KEY)) === '2027-01-01T15:16:11.632Z');
check('and a delivery does not move the exchange time', (await read(LAST_EXCHANGE_KEY)) === '2027-01-01T10:00:00.000Z');
const listener = fs.readFileSync(path.join(process.cwd(), 'backend/src/core/sync/firestoreListen.ts'), 'utf8');
check('the live listener writes the delivery mark, not the exchange mark',
  listener.includes('recordLastDelivery(') && !listener.includes('recordLastExchange('));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
