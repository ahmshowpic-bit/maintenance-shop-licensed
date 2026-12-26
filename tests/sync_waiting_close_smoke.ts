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
import { captureWaitingCloseCandidates, closeAlreadyPresentWaiting } from '../backend/src/core/sync/waitingClose';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-waiting-close-'));
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
try {
  migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: opened.capabilities });
  const raw = opened.db;
  const db = new NodeADb(raw);
  const customer = raw.prepare("INSERT INTO customers (name) VALUES ('Local') RETURNING id").get() as { id: number };
  const repair = raw.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, total) VALUES (1, 'DV-0001', ?, 0) RETURNING id").get(customer.id) as { id: number };
  const repairUid = (raw.prepare("SELECT uid FROM sync_uid WHERE tbl = 'repairs' AND local_id = ?").get(repair.id) as { uid: string }).uid;
  const category = raw.prepare("SELECT id FROM categories ORDER BY id LIMIT 1").get() as { id: number };
  const item = raw.prepare("INSERT INTO items (name, name_norm, category_id) VALUES ('Part', 'part', ?) RETURNING id").get(category.id) as { id: number };
  const itemUid = (raw.prepare("SELECT uid FROM sync_uid WHERE tbl = 'items' AND local_id = ?").get(item.id) as { uid: string }).uid;
  const at1 = '2026-12-20T10:00:00.000Z';
  const at2 = '2026-12-20T10:00:01.000Z';
  raw.prepare("INSERT INTO capital_transactions (amount, kind, created_at) VALUES (250, 'deposit', ?)").run(at1);
  raw.prepare("INSERT INTO profit_transactions (amount, kind, created_at) VALUES (200, 'adjustment', ?)").run(at1);
  raw.prepare('INSERT INTO repair_payments (repair_id, amount, paid_at) VALUES (?, 5000, ?)').run(repair.id, at1);
  raw.prepare("INSERT INTO stock_movements (item_id, change_qty, reason, created_at) VALUES (?, 1, 'purchase_receipt', ?)").run(item.id, at1);

  const insertWaiting = raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)');
  const capRow = JSON.stringify({ id: 101, amount: 250, kind: 'deposit', created_at: at1, ref_type: 'repair', ref_id: 404 });
  insertWaiting.run('capital_transactions', 101, 'ref_id', 'phone', capRow);
  insertWaiting.run('capital_transactions', 102, 'ref_id', 'phone', capRow); // same identity, but only one local counterpart
  const capMissing = JSON.stringify({ id: 103, amount: 100, kind: 'deposit', created_at: at2, ref_type: 'repair', ref_id: 405 });
  insertWaiting.run('capital_transactions', 103, 'ref_id', 'phone', capMissing);
  const profitRow = JSON.stringify({ id: 201, amount: 200, kind: 'adjustment', created_at: at1, ref_type: 'repair', ref_id: 404 });
  insertWaiting.run('profit_transactions', 201, 'ref_id', 'phone', profitRow);
  const paymentRow = JSON.stringify({ id: 301, repair_id: 9001, amount: 5000, paid_at: at1, deleted_at: null, __refs: { repair_id: repairUid } });
  insertWaiting.run('repair_payments', 301, 'repair_id', 'phone', paymentRow);
  const stockRow = JSON.stringify({ id: 401, item_id: 9002, change_qty: 1, reason: 'purchase_receipt', created_at: at1, __refs: { item_id: itemUid } });
  insertWaiting.run('stock_movements', 401, 'item_id', 'phone', stockRow);
  const nonLedgerRow = JSON.stringify({ id: 9001, customer_id: 424242, preserve: 'evidence' });
  insertWaiting.run('repairs', 9001, 'customer_id', 'phone', nonLedgerRow);

  assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM sync_waiting WHERE closed_at IS NOT NULL").get()!.n, 0,
    'migration must not mark anything at install');
  const candidates = await captureWaitingCloseCandidates(db);
  assert.equal(candidates.length, 6);
  const first = await closeAlreadyPresentWaiting(db, candidates);
  assert.deepEqual(first, { candidates: 6, closed: 4, openCandidates: 2, resolvedCandidates: 0, openInScope: 2, openAll: 3 });
  const saved = await db.all<{ tbl: string; remote_id: number; closed_at: string | null; closed_reason: string | null; row: string }>(
    'SELECT tbl, remote_id, closed_at, closed_reason, row FROM sync_waiting ORDER BY id');
  for (const id of [101, 201, 301, 401]) {
    const row = saved.find((r) => r.remote_id === id)!;
    assert.equal(row.closed_reason, 'already-present');
    assert.ok(row.closed_at);
    assert.equal(row.row, id === 101 ? capRow : id === 201 ? profitRow : id === 301 ? paymentRow : stockRow,
      'the saved row JSON must remain byte-for-byte unchanged');
  }
  assert.equal(saved.find((r) => r.remote_id === 102)?.closed_at, null, 'one-to-one multiplicity must not over-close an identical tuple');
  assert.equal(saved.find((r) => r.remote_id === 103)?.closed_at, null, 'a missing local row stays open');
  assert.equal(saved.find((r) => r.remote_id === 9001)?.closed_at, null, 'non-target waiting rows stay open');
  assert.equal((await closeAlreadyPresentWaiting(db, candidates)).closed, 0, 'the approved one-time pass cannot later close new rows');

  assert.deepEqual(await openWaiting(db), [
    { tbl: 'repairs', remoteId: 9001, column: 'customer_id', peer: 'phone', at: (await db.get<{ at: string }>('SELECT at FROM sync_waiting WHERE remote_id = 9001'))!.at, tries: 1 },
    { tbl: 'capital_transactions', remoteId: 103, column: 'ref_id', peer: 'phone', at: (await db.get<{ at: string }>('SELECT at FROM sync_waiting WHERE remote_id = 103'))!.at, tries: 1 },
    { tbl: 'capital_transactions', remoteId: 102, column: 'ref_id', peer: 'phone', at: (await db.get<{ at: string }>('SELECT at FROM sync_waiting WHERE remote_id = 102'))!.at, tries: 1 },
  ]);
  assert.equal(await waitingCount(db), 3, 'closed ledger rows do not count as active waiting work');
  const triesBeforeGuard = await db.all<{ tbl: string; remote_id: number; tries: number }>(
    'SELECT tbl, remote_id, tries FROM sync_waiting WHERE closed_at IS NULL');
  await applyMergeBundle(db, { from: 'phone', rows: {} }, { skipWaiting: new Set(['capital_transactions:102', 'capital_transactions:103', 'repairs:9001']) });
  const triesAfterGuard = await db.all<{ tbl: string; remote_id: number; tries: number }>(
    'SELECT tbl, remote_id, tries FROM sync_waiting WHERE closed_at IS NULL');
  assert.deepEqual(triesAfterGuard, triesBeforeGuard, 'captured rows are held out of retry until a full exchange succeeds');

  await db.run("UPDATE sync_waiting SET closed_at = '2026-12-26T12:00:00.000Z', closed_reason = 'already-present' WHERE tbl = 'repairs' AND remote_id = 9001");
  await applyMergeBundle(db, { from: 'phone', rows: {} });
  const stillClosed = await db.get<{ closed_at: string | null; closed_reason: string | null; row: string; tries: number }>(
    "SELECT closed_at, closed_reason, row, tries FROM sync_waiting WHERE tbl = 'repairs' AND remote_id = 9001");
  assert.equal(stillClosed?.row, nonLedgerRow);
  const arrival = { id: 9001, customer_id: 424242, note: 'fresh delivery' };
  const applied = await applyMergeBundle(db, { from: 'phone', rows: { repairs: [arrival] } });
  const reopened = await db.get<{ closed_at: string | null; closed_reason: string | null; row: string; tries: number }>(
    "SELECT closed_at, closed_reason, row, tries FROM sync_waiting WHERE tbl = 'repairs' AND remote_id = 9001");
  assert.ok(applied.waiting?.some((r) => r.tbl === 'repairs' && r.remoteId === 9001));
  assert.equal(reopened?.closed_at, null, 'a new same-key waiting arrival reopens the row');
  assert.equal(reopened?.closed_reason, null, 'reopening clears the old close reason');
  assert.deepEqual(JSON.parse(reopened!.row), { ...arrival, __tbl: 'repairs' });
  console.log('PASS one-time waiting closure proves each ledger tuple, preserves JSON, honors multiplicity, excludes install-time marks, hides closed rows, and reopens changed arrivals');
} finally {
  opened.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
