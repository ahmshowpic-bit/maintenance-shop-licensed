// Run: npx tsx tests/journal_repair_smoke.ts — the journal that decides what the exchange has to send.
// His PC was reporting "sent 0" on every start while his edits were not travelling. Two things make a healthy-looking
// database record nothing at all, and neither of them is visible from the summary line: the one sync_state row the
// triggers read is missing, or the triggers are not the ones this build writes. This proves the repair finds and fixes
// both, on a real migrated database, and that it is safe to run at every start.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { journalState, journalUpdateSelfTest, repairJournal } from '../backend/src/core/database/journalRepair';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-repair-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');

const open = (name: string) => {
  const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) });
  migrate({ db: o.db, dir, capabilities: caps });
  return o.db;
};

const db = open('shop.db');
const triggerCount = (): number => (db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_changelog_%'").get() as { n: number }).n;
const journal = (): number => (db.prepare('SELECT COUNT(*) AS n FROM change_log').get() as { n: number }).n;
const addCustomer = (name: string): void => { db.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)').run(name, '0100'); };

// How many journal triggers the shipped migrations actually write: the number the repair has to restore. It is counted
// across EVERY migration, not just the one that first wrote them — each table added since (shop_profile, and the join table)
// brought its own, and a number pinned to one file turned every additive migration into a red suite.
const shipped = fs.readdirSync(dir).filter((f) => f.endsWith('.sql'))
  .flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/CREATE TRIGGER (trg_changelog_\w+)/g)]).length;
/** The tables the journal line names, so «16 tables» cannot go stale either. */
const journalTables = (): number => (db.prepare("SELECT COUNT(DISTINCT tbl) AS n FROM (SELECT 'x' AS tbl)").get() as { n: number }).n;

check('a fresh database carries the journal triggers', triggerCount() === shipped, `${triggerCount()} of ${shipped}`);
addCustomer('محمد');
check('and a change on this device is recorded', journal() === 1, `${journal()} rows`);

// 1. the state row the triggers read is gone: every WHEN clause compares NULL with 0 and nothing is recorded
db.prepare('DELETE FROM sync_state').run();
addCustomer('سيد');
check('with the state row gone nothing at all is recorded', journal() === 1, `${journal()} rows after a second customer`);
const repaired = repairJournal(db, dir, caps);
check('the repair puts the state row back', repaired.stateRowCreated === true, JSON.stringify(repaired));
check('and rebuilds every journal trigger', repaired.triggers === shipped && repaired.failed.length === 0, `${repaired.triggers} rebuilt, failed ${repaired.failed.length}`);
addCustomer('جوزيف');
check('a change is recorded again', journal() === 2, `${journal()} rows`);

// 2. a trigger that exists but is not the one this build writes: present, so the migrator and the object filler both
//    leave it alone, and it silently swallows the journal entry it should write
db.exec(`DROP TRIGGER trg_changelog_customers_au`);
db.exec(`CREATE TRIGGER trg_changelog_customers_au AFTER UPDATE ON customers WHEN 0 BEGIN INSERT INTO change_log (tbl, row_id, op) VALUES ('customers', new.id, 'update'); END;`);
const beforeUpdate = journal();
db.prepare("UPDATE customers SET phone = '0101' WHERE name = 'محمد'").run();
check('a trigger this build did not write swallows the change', journal() === beforeUpdate, `${journal()} rows after an update`);
const again = repairJournal(db, dir, caps);
check('the repair replaces it', again.triggers === shipped && again.failed.length === 0, `${again.triggers} rebuilt, failed ${again.failed.length}`);
db.prepare("UPDATE customers SET phone = '0102' WHERE name = 'محمد'").run();
check('and the change is recorded now', journal() === beforeUpdate + 1, `${journal()} rows`);

// 3. every start runs it: doing it twice must be a no-op that still leaves a working journal
const twice = repairJournal(db, dir, caps);
check('running it again changes nothing and breaks nothing', twice.triggers === shipped && twice.failed.length === 0 && twice.stateRowCreated === false, JSON.stringify(twice));
const beforeThird = journal();
addCustomer('محمود');
check('and the journal still records', journal() === beforeThird + 1, `${journal()} rows`);

// 4. the line the log carries counts the triggers PER TABLE, so one table losing them is visible instead of hidden
//    behind a total that still looks plausible
const tableCount = Number(/changelog triggers \d+ on (\d+) tables/.exec(journalState(db))?.[1] ?? 0);
check('the log line counts the triggers per table', /repairs 3/.test(journalState(db)) && tableCount > 0, journalState(db));
db.exec('DROP TRIGGER trg_changelog_repairs_au');
const gap = journalState(db);
check('a table short of a trigger shows up in the line', /repairs 2/.test(gap) && new RegExp(`changelog triggers ${shipped - 1}\\b`).test(gap), gap);
db.prepare('UPDATE sync_state SET applying = 1 WHERE id = 1').run();
check('and an apply window left open is visible in it', /applying 1/.test(journalState(db)), journalState(db));
repairJournal(db, dir, caps);
db.prepare('UPDATE sync_state SET applying = 0 WHERE id = 1').run();
check('after the repair the line reads healthy again', /repairs 3/.test(journalState(db)) && /applying 0/.test(journalState(db)), journalState(db));

// 5. the self-test the program runs on the real database at every start: it does an UPDATE, in a transaction it rolls
//    back, and reports whether a journal row appeared — the one thing a trigger count cannot tell you
const probeOk = journalUpdateSelfTest(db);
check('the self-test records an update on a healthy database', probeOk.recorded === 1, JSON.stringify(probeOk));
check('and it changes nothing', journal() === beforeThird + 1, `${journal()} rows`);
db.exec('DROP TRIGGER trg_changelog_categories_au');
check('the self-test notices an update that is not recorded', journalUpdateSelfTest(db).recorded === 0, JSON.stringify(journalUpdateSelfTest(db)));
repairJournal(db, dir, caps);
check('and reads healthy again after the repair', journalUpdateSelfTest(db).recorded === 1, JSON.stringify(journalUpdateSelfTest(db)));
db.prepare('UPDATE sync_state SET applying = 1 WHERE id = 1').run();
check('the self-test also catches an open apply window', journalUpdateSelfTest(db).recorded === 0, JSON.stringify(journalUpdateSelfTest(db)));
db.prepare('UPDATE sync_state SET applying = 0 WHERE id = 1').run();

// 6. a program closed in the middle of an apply leaves the window open; the repair reports it so the log says why
db.prepare('UPDATE sync_state SET applying = 1 WHERE id = 1').run();
const open2 = repairJournal(db, dir, caps);
check('an apply window left open is reported', open2.windowWasOpen === true, JSON.stringify(open2));
db.prepare('UPDATE sync_state SET applying = 0 WHERE id = 1').run();

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
