/**
 * The head of the queue that never moved.
 *
 * One change the other device could not apply — a row waiting for a parent it does not have — stopped the ack
 * watermark for ever. Everything after it stayed unconfirmed on this device, the pending count never returned to zero,
 * and the reconcile pass, which refuses to run on a non-empty queue, was shut for as long as the parent stayed missing.
 * The export showed exactly that: طابوري=100 with the peer's queue at 0 and the pass gated at queue-busy.
 *
 * What this proves:
 *   BEFORE  the shipped count and the shipped send queue include a row the peer is holding;
 *   AFTER   neither does, and the row goes back into both the moment the peer stops holding it;
 *   AFTER   the ack watermark passes a parked row, by name, so the sender keeps it and stops counting it;
 *   AND     the watermark still stops at a gap (a rejected row is never acked as if it had applied).
 *
 * Run from the repo root: npx tsx tests/held_queue_smoke.ts (scripts/run-smoke.mjs runs it)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3-multiple-ciphers';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { PEER_HELD_KEY, pendingChanges, heldByPeerSql, peerHeldKeys } from '../backend/src/core/database/changeLog';
import { ownPendingCount } from '../backend/src/core/sync/compare';
import { advanceThrough } from '../backend/src/core/sync/firestore';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-held-'));

// ---------------------------------------------------------------- the tables the two counts read
const raw = new Database(path.join(tmp, 'shop.db'));
raw.exec(`
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE sync_uid (tbl TEXT NOT NULL, local_id INTEGER NOT NULL, uid TEXT NOT NULL, PRIMARY KEY (tbl, local_id));
  CREATE TABLE change_log (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    tbl TEXT NOT NULL, row_id INTEGER NOT NULL, op TEXT NOT NULL, actor TEXT,
    doc_id TEXT, row_json TEXT, base_json TEXT, wire_json TEXT, frozen_at TEXT,
    sent_at TEXT, acked_at TEXT, superseded_at TEXT
  );
`);
const db = new NodeADb(raw);
// three local rows, each with one change in the journal, none of them confirmed
raw.exec(`INSERT INTO sync_uid (tbl, local_id, uid) VALUES ('repair_items', 1, 'u-item'), ('items', 2, 'u-stock'), ('repairs', 3, 'u-repair')`);
for (const [tbl, id] of [['repair_items', 1], ['items', 2], ['repairs', 3]] as const) {
  raw.prepare("INSERT INTO change_log (tbl, row_id, op, row_json) VALUES (?, ?, 'insert', '{}')").run(tbl, id);
}

// ---------------------------------------------------------------- BEFORE: the peer's hold is invisible to both
const shippedCount = (raw.prepare('SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL').get() as { n: number }).n;
const shippedQueue = (raw.prepare('SELECT seq FROM change_log WHERE sent_at IS NULL AND superseded_at IS NULL ORDER BY seq').all() as Array<{ seq: number }>).map((r) => r.seq);
check('BEFORE: the shipped count includes every unconfirmed change', shippedCount === 3, String(shippedCount));
check('BEFORE: the shipped send queue includes the row the peer is holding', shippedQueue.length === 3, shippedQueue.join(','));

// ---------------------------------------------------------------- the peer says it is holding one row
await db.run('INSERT INTO settings (key, value) VALUES (?, ?)', PEER_HELD_KEY, JSON.stringify(['repair_items:u-item']));
check('the held key is readable', (await peerHeldKeys(db)).join(',') === 'repair_items:u-item');

// ---------------------------------------------------------------- AFTER: neither count nor queue carries it
const afterCount = await ownPendingCount(db);
check('AFTER: a row the peer is holding is not outstanding work', afterCount === 2, String(afterCount));
const afterQueue = (await pendingChanges(db)).map((e) => `${e.tbl}:${e.rowId}`);
check('AFTER: it is not in the send queue either, and the others still are',
  afterQueue.join(',') === 'items:2,repairs:3', afterQueue.join(','));

// a held key for another row in the same table does not silence this one
await db.run('UPDATE settings SET value = ? WHERE key = ?', JSON.stringify(['repair_items:someone-else']), PEER_HELD_KEY);
check('a held key for a different row leaves this row in the queue',
  (await pendingChanges(db)).length === 3 && (await ownPendingCount(db)) === 3);

// the peer stops holding it: the row is work again, without any other bookkeeping
await db.run('UPDATE settings SET value = ? WHERE key = ?', JSON.stringify(['repair_items:u-item']), PEER_HELD_KEY);
check('clearing the hold returns the row to the queue', (await pendingChanges(db)).length === 2 && (await ownPendingCount(db)) === 2);
await db.run('DELETE FROM settings WHERE key = ?', PEER_HELD_KEY);
check('no hold recorded at all means no exclusion', (await pendingChanges(db)).length === 3 && (await ownPendingCount(db)) === 3);
check('the exclusion is a condition on the change (by uid), not on the table', heldByPeerSql('c').includes('sync_uid') && heldByPeerSql('c').includes('json_each'));

// ---------------------------------------------------------------- the watermark
const landed = new Set([1]);
const parked = new Set([2]);
check('BEFORE: the watermark stops in front of a parked row', advanceThrough(0, landed) === 1);
check('AFTER: it passes a row the merge parked waiting for its parent', advanceThrough(0, landed, parked) === 2);
check('a gap still stops it: nothing is acked past a rejected row', advanceThrough(0, new Set([1, 3]), new Set([2])) === 3 && advanceThrough(0, new Set([1, 3])) === 1);
check('an empty run leaves the watermark where it was', advanceThrough(7, new Set(), new Set()) === 7);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
