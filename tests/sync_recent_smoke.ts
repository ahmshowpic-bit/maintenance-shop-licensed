// Run: npx tsx tests/sync_recent_smoke.ts — the "what moved between my two devices" list on the settings screen.
// Both directions have to be there, or the list quietly lies: the journal only knows what LEFT this device, and rows
// that arrive are applied with the journal paused, so the incoming side comes from sync_recent (migration 035).
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';
import { pruneRecent, recentChanges, RECENT_DAYS } from '../backend/src/core/sync/recent';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-recent-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };

const ph = open('ph.db'); const pc = open('pc.db');
const store = memoryStore();
const phone = () => syncOnce(ph.adb, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc.adb, { device: 'pc', peer: 'android', store });

check('a fresh pair has nothing to show', (await recentChanges(pc.adb)).length === 0);

// the phone creates a customer and a repair
ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','0100')").run();
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, problem) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair','شاشة')").run();
await phone(); await computer();
const arrived = await recentChanges(pc.adb);
check('what arrived is listed, newest first', arrived.length >= 2 && arrived[0]!.at >= arrived[arrived.length - 1]!.at, arrived.map((r) => `${r.direction}:${r.tbl}`).join(', '));
check('and it says it came FROM the phone', arrived.every((r) => r.direction === 'in'), arrived.map((r) => r.direction).join(','));
check('the repair is named the way he knows it', arrived.some((r) => r.tbl === 'repairs' && r.label === 'DV-0001'), arrived.filter((r) => r.tbl === 'repairs').map((r) => r.label).join(','));
check('the customer is named too', arrived.some((r) => r.tbl === 'customers' && r.label === 'محمد'), arrived.filter((r) => r.tbl === 'customers').map((r) => r.label).join(','));
check('nothing is listed as leaving before the phone has confirmed it', (await recentChanges(ph.adb)).filter((r) => r.direction === 'out').length === 0);

// the phone confirms, so its own change counts as delivered and shows as going out
await phone();
const wentOut = await recentChanges(ph.adb);
check('after the confirmation the phone lists what it sent', wentOut.some((r) => r.direction === 'out' && r.tbl === 'repairs'), wentOut.map((r) => `${r.direction}:${r.tbl}`).join(', '));

// the PC changes the status, the phone takes it: the PC's list shows it going out, the phone's shows it coming in
pc.db.prepare("UPDATE repairs SET status = 'ready' WHERE id = 1").run();
await computer(); await phone(); await computer();
const pcList = await recentChanges(pc.adb);
const phList = await recentChanges(ph.adb);
check('the PC shows the status it sent as going out', pcList.some((r) => r.direction === 'out' && r.tbl === 'repairs'), pcList.map((r) => `${r.direction}:${r.tbl}:${r.op}`).join(', '));
check('the phone shows it as arriving', phList.some((r) => r.direction === 'in' && r.tbl === 'repairs'), phList.map((r) => `${r.direction}:${r.tbl}`).join(', '));
check('and the phone applied it, so nothing is waiting as a question', (ph.db.prepare("SELECT status FROM repairs WHERE id = 1").get() as { status: string }).status === 'ready');

// one line per row, not one per event: the journal keeps a separate entry for every change this device made, so a
// row he edits four more times must still be one thing in the list, showing where it moved last
for (const status of ['in_repair', 'ready', 'in_repair']) {
  ph.db.prepare('UPDATE repairs SET status = ? WHERE id = 1').run(status);
  await phone(); await computer(); await phone();
}
const journalEntries = (ph.db.prepare("SELECT COUNT(*) AS n FROM change_log WHERE tbl = 'repairs' AND row_id = 1 AND sent_at IS NOT NULL").get() as { n: number }).n;
const repairLines = (await recentChanges(ph.adb)).filter((r) => r.tbl === 'repairs');
check('the journal really does hold several entries for that one row', journalEntries >= 4, `${journalEntries} entries`);
check('but the list shows the repair once', repairLines.length === 1, `${repairLines.length} lines: ${repairLines.map((r) => `${r.direction}:${r.op}`).join(', ')}`);
check('and the newest move is the one that names the direction', repairLines[0]?.direction === 'out', repairLines[0] ? `${repairLines[0].direction} at ${repairLines[0].at}` : 'none');
const pcRepairLines = (await recentChanges(pc.adb)).filter((r) => r.tbl === 'repairs');
check('the other side lists it once too, and says it came in', pcRepairLines.length === 1 && pcRepairLines[0]?.direction === 'in', pcRepairLines.map((r) => r.direction).join(',') || 'none');
const wholeList = await recentChanges(ph.adb);
check('no row appears twice anywhere in the list', new Set(wholeList.map((r) => r.key)).size === wholeList.length, `${wholeList.length} lines, ${new Set(wholeList.map((r) => r.key)).size} keys`);


// The card shows both directions at once: one row that came in and one that went out. A row is one line, so this needs
// two rows — the same row cannot be in both lists any more.
pc.db.prepare("UPDATE customers SET phone = '0111' WHERE id = 1").run();
await computer(); await phone();
const both = await recentChanges(ph.adb);
check('a row that arrived and a row that left are both in the list', both.some((r) => r.direction === 'in') && both.some((r) => r.direction === 'out'), both.map((r) => `${r.tbl}:${r.direction}`).join(', '));
check('and the repair is still one line', both.filter((r) => r.tbl === 'repairs').length === 1, both.filter((r) => r.tbl === 'repairs').map((r) => r.direction).join(','));

// the cap
const capped = await recentChanges(pc.adb, 1);
check('the list is capped when asked', capped.length === 1, `${capped.length}`);
check('and the newest is the one kept', capped[0]?.key === (await recentChanges(pc.adb))[0]?.key, capped[0]?.key ?? 'none');

// the window
pc.db.prepare("UPDATE sync_recent SET at = '2020-01-01T00:00:00.000Z'").run();
check('an entry older than the window is dropped', (await pruneRecent(pc.adb)) > 0 && (await recentChanges(pc.adb)).filter((r) => r.direction === 'in').length === 0, `kept ${(await recentChanges(pc.adb)).length} of the list`);
check('the window is the number of days the card claims', RECENT_DAYS === 14, String(RECENT_DAYS));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
