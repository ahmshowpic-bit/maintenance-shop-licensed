import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { recordSyncDiag, syncDiagFacts, syncDiagText } from '../backend/src/core/sync/diagnostics';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-diag-facts-'));
const opened = openDatabase({ path: path.join(tmp, 'shop.db'), key: crypto.randomBytes(32) });
try {
  migrate({ db: opened.db, dir: path.join(process.cwd(), 'backend/src/migrations'), capabilities: opened.capabilities });
  const raw = opened.db;
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)').run(
    'repairs', 51, 'customer_id', 'pc', JSON.stringify({ customer_id: 740 }));
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)').run(
    'capital_transactions', 52, 'ref_id', 'pc', JSON.stringify({ amount: 250, kind: 'deposit', created_at: '2026-12-20T10:00:00.000Z', ref_type: 'repair', ref_id: 740 }));
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)').run(
    'capital_transactions', 55, 'ref_id', 'pc', JSON.stringify({ amount: 250, kind: 'deposit', created_at: '2026-12-20T10:00:00.000Z', ref_type: 'repair', ref_id: 741 }));
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)').run(
    'capital_transactions', 56, 'ref_id', 'pc', JSON.stringify({ amount: 100, kind: 'deposit', created_at: '2026-12-20T10:00:01.000Z', ref_type: 'repair', ref_id: 742 }));
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)').run(
    'profit_transactions', 53, 'ref_id', 'pc', JSON.stringify({ amount: 200, kind: 'repair_collection', created_at: '2026-12-20T10:00:00.000Z', ref_type: 'repair', ref_id: 740 }));
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)').run(
    'profit_transactions', 57, 'ref_id', 'pc', JSON.stringify({ amount: -50, kind: 'withdraw', created_at: '2026-12-20T10:00:01.000Z', ref_type: 'repair', ref_id: 743 }));
  raw.prepare('INSERT INTO sync_waiting (tbl, remote_id, column_name, peer, row) VALUES (?, ?, ?, ?, ?)').run(
    'repairs', 54, 'repair_id', 'pc', '{malformed json');
  raw.prepare("INSERT INTO sync_conflict (tbl, remote_id, local_id, reason, peer, detail, remote_row) VALUES ('repairs', 61, 0, 'rejected', 'android', ?, '{}')").run('bad row\nnot a second diagnostic line');
  raw.prepare("INSERT INTO sync_deferred (tbl, remote_id, parent_tbl, parent_local_id, row) VALUES ('repair_payments', 71, 'repairs', 740, '{}')").run();
  raw.prepare("INSERT INTO sync_report (tbl, remote_id, peer, detail) VALUES ('stock_movements', 81, 'android', 'waiting report')").run();
  raw.prepare("INSERT INTO capital_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (250, 'deposit', 'repair', 740, '2026-12-20T10:00:00.000Z')").run();
  raw.prepare("INSERT INTO profit_transactions (amount, kind, ref_type, ref_id, created_at) VALUES (200, 'repair_collection', 'repair', 740, '2026-12-20T10:00:00.000Z')").run();

  const before = (raw.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
  const text = await syncDiagFacts(new NodeADb(raw));
  const after = (raw.prepare('SELECT total_changes() AS n').get() as { n: number }).n;

  assert.match(text, /^الحقائق/m);
  assert.ok(text.includes('"repairs" | "customer_id"=740 | 1'), text);
  assert.ok(text.includes('"capital_transactions" | النوع="repair" | المرجع=740 | عدد=1 | المجموع=250'), text);
  assert.ok(text.includes('"capital_transactions" | منتظرة=3 | موجودة=2 | مجموع الموجود=500 | غير موجودة=1 | مجموع غير الموجودة=100'), text);
  assert.ok(text.includes('"profit_transactions" | منتظرة=2 | موجودة=1 | مجموع الموجود=200 | غير موجودة=1 | مجموع غير الموجودة=-50'), text);
  assert.ok(text.includes('المطابقة دقيقة حسب المبلغ والنوع ووقت الإنشاء فقط؛ الحركات المنفصلة المتطابقة تمامًا قد لا يمكن تمييزها'), text);
  assert.ok(text.includes('الصفوف المرفوضة غير المحلولة: 1'), text);
  assert.ok(text.includes('bad row\\nnot a second diagnostic line'), text);
  assert.ok(text.includes('صفوف مؤجلة: 1'), text);
  assert.ok(text.includes('تقارير غير معروضة: 1'), text);
  assert.ok(text.includes('حركات الدرج=1 | مجموع الدرج=250'), text);
  assert.ok(text.includes('حركات الأرباح=1 | مجموع الأرباح=200'), text);
  assert.ok(text.includes('capital_transactions (amount | kind | created_at):'), text);
  assert.ok(text.includes('  250 | "deposit" | "2026-12-20T10:00:00.000Z"'), text);
  assert.ok(text.includes('profit_transactions (amount | kind | created_at):'), text);
  assert.ok(text.includes('repair_payments (repair uid | amount | paid_at | deleted_at):'), text);
  assert.ok(text.includes('stock_movements (item uid | change_qty | reason | created_at):'), text);
  assert.ok(text.includes('"capital_transactions" | صفوف=1'), text);
  assert.ok(text.includes('صفوف مغلقة كموجودة مسبقًا: 0'), text);
  assert.equal(after, before, 'diagnostics must remain read-only');
  recordSyncDiag({ gate: 'exchange', outcome: 'ok-with-errors', error: 'drain: unavailable', closedWaiting: 4, openWaiting: 2 });
  assert.match(syncDiagText(), /exchange \| ok-with-errors.*waiting-closed=4 waiting-open=2.*err=drain: unavailable/);
  console.log('PASS sync diagnostics export includes queue facts, ledger amounts, rejected/deferred/report counts, table totals and performs no writes');
} finally {
  opened.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
