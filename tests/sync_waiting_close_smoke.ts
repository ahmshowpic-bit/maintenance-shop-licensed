import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { applyMergeBundle } from '../backend/src/core/sync/merge';
import { openWaiting, waitingCount } from '../backend/src/core/sync/conflicts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-waiting-close-'));
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
try {
  migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: opened.capabilities });
  const raw = opened.db;
  const db = new NodeADb(raw);
  const original = JSON.stringify({ id: 9001, customer_id: 424242, preserve: 'evidence' });
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)')
    .run('repairs', 9001, 'customer_id', 'pc', original);

  await db.run("UPDATE sync_waiting SET closed_at = '2026-12-26T12:00:00.000Z', closed_reason = 'already-present' WHERE tbl = 'repairs' AND remote_id = 9001");
  const closed = await db.get<{ closed_at: string | null; closed_reason: string | null; row: string; tries: number }>(
    "SELECT closed_at, closed_reason, row, tries FROM sync_waiting WHERE tbl = 'repairs' AND remote_id = 9001");
  assert.equal(closed?.closed_at, '2026-12-26T12:00:00.000Z');
  assert.equal(closed?.closed_reason, 'already-present');
  assert.equal(closed?.row, original, 'closure must keep the original row JSON unchanged');

  assert.deepEqual(await openWaiting(db), [], 'closed rows are hidden from the user-visible waiting list');
  assert.equal(await waitingCount(db), 0, 'closed rows do not hold the active queue count');
  await applyMergeBundle(db, { from: 'phone', rows: {} });
  const stillClosed = await db.get<{ closed_at: string | null; closed_reason: string | null; row: string; tries: number }>(
    "SELECT closed_at, closed_reason, row, tries FROM sync_waiting WHERE tbl = 'repairs' AND remote_id = 9001");
  assert.deepEqual(stillClosed, closed, 'closed rows are not retried or rewritten');

  const arrival = { id: 9001, customer_id: 424242, note: 'fresh delivery' };
  const applied = await applyMergeBundle(db, { from: 'phone', rows: { repairs: [arrival] } });
  const reopened = await db.get<{ closed_at: string | null; closed_reason: string | null; row: string; tries: number }>(
    "SELECT closed_at, closed_reason, row, tries FROM sync_waiting WHERE tbl = 'repairs' AND remote_id = 9001");
  assert.ok(applied.waiting?.some((r) => r.tbl === 'repairs' && r.remoteId === 9001));
  assert.equal(reopened?.closed_at, null, 'a conflicting new wait reopens the row');
  assert.equal(reopened?.closed_reason, null, 'reopening clears the old close reason');
  assert.equal(reopened?.tries, 2);
  assert.deepEqual(JSON.parse(reopened!.row), { ...arrival, __tbl: 'repairs' });
  assert.deepEqual((await openWaiting(db)).map((r) => r.remoteId), [9001]);
  assert.equal(await waitingCount(db), 1);
  console.log('PASS sync waiting closure keeps evidence, filters closed rows from readers/retries, and reopens a same-key arrival');
} finally {
  opened.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
