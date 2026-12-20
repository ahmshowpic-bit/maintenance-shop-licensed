// Runs with the smoke suite. Live, 20 Dec 2026, minutes after the pair came up: the computer walked him through a stream
// of windows, one per field, about his shop's own details. His words: «التطبيق كان فاضي المفروض ده ميرحش للكومبيوتر كتعارض»
// — the phone was empty, and its empty values travelled as edits.
//
// Two defects, both fixed at the source:
//  1. The startup sweep journaled a row it had never agreed AND that held nothing (the blank shop_profile row every
//     install seeds) and the schema's own seed categories: an empty phone published ten changes it never made.
//  2. The merge wrote a review entry for every field where the arriving value replaced a local one, even when the local
//     value was nothing, and the home-screen popup shows one dialog per entry. A fresh phone adopting the shop's details
//     therefore walked him through name, phone and address as three separate windows.
//
// What must be true instead: an empty phone pairs, publishes nothing, raises no question and no review entry; then one
// real edit on the phone crosses in exactly one change.
import { makeWorld, claim, pairAndBootstrap, checker } from './protocol_harness';
import { firestoreExchange } from '../backend/src/core/sync/firestore';
import { openConflicts } from '../backend/src/core/sync/conflicts';
import { openReview, sweepUnjournaled } from '../backend/src/core/sync/merge';
import { localBootstrap } from '../backend/src/core/sync/protocol';

const { check, done } = checker();
const { pc, phone } = await makeWorld();
await claim(pc);

await pc.db.run("UPDATE shop_profile SET name = ?, phone = ?, address = ? WHERE id = 1", 'AHMED FIX PRO', '01000000001', 'اسيوط الفتح');
await pc.db.run("INSERT INTO customers (name, phone) VALUES ('عميل','01000000002')");
const blank = await phone.db.get<{ name: string; phone: string; address: string }>('SELECT name, phone, address FROM shop_profile WHERE id = 1');
check('1 the phone starts with a blank shop row of its own', blank?.name === '' && blank?.phone === '' && blank?.address === '');

const swept = await sweepUnjournaled(phone.db);
check('2 the sweep journals nothing on an empty phone', swept.journaled === 0, JSON.stringify(swept));
const journal = await phone.db.all<{ tbl: string }>('SELECT tbl FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL');
check('2 and it holds nothing to publish', journal.length === 0, JSON.stringify(journal.map((j) => j.tbl)));

await pairAndBootstrap(pc, phone);
check('3 the phone is verified', (await localBootstrap(phone.db)).state === 'verified');
check('4 a freshly paired empty phone raises no question on the computer', (await openConflicts(pc.db, 20)).length === 0,
  JSON.stringify((await openConflicts(pc.db, 20)).map((c) => [c.tbl, c.reason])));
check('4 and files no review entry', (await openReview(pc.db, 20)).length === 0, JSON.stringify((await openReview(pc.db, 20)).map((r) => [r.tbl, r.column])));
check('4 nor does the phone', (await openReview(phone.db, 20)).length === 0);
check('4 the phone holds the computer\'s shop details',
  JSON.stringify(await phone.db.get('SELECT name, phone, address FROM shop_profile WHERE id = 1'))
  === JSON.stringify({ name: 'AHMED FIX PRO', phone: '01000000001', address: 'اسيوط الفتح' }));

await phone.db.run("UPDATE shop_profile SET phone = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 1", '01111111111');
const pending = await phone.db.all<{ tbl: string }>('SELECT tbl FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL');
check('5 one real edit on the phone makes exactly one change', pending.length === 1 && pending[0]!.tbl === 'shop_profile', JSON.stringify(pending));
await firestoreExchange(phone.db, phone.ctx);
await firestoreExchange(pc.db, pc.ctx);
check('5 the edit reaches the computer', (await pc.db.get<{ phone: string }>('SELECT phone FROM shop_profile WHERE id = 1'))?.phone === '01111111111');
check('5 and it is not a question', (await openConflicts(pc.db, 20)).length === 0);
check('5 and not a review entry', (await openReview(pc.db, 20)).length === 0);
done();
