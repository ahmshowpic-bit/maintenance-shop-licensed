// Run: npx tsx tests/sync_stale_packet_smoke.ts — the packet the other device leaves in the folder.
// The other device keeps its packet there until it has something new to send, so the same one is read on every exchange.
// Reading it twice is not harmless: once the other device has confirmed our change, the baseline IS that change, so an
// older row inside the same packet looks like a change from the other side, gets applied, and undoes the edit he just
// made and watched arrive. This is the sequence that was broken on his PC; it must stay fixed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { syncOnce, memoryStore } from '../backend/src/core/sync/transport';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stale-packet-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = (name: string) => { const o = openDatabase({ path: path.join(tmp, name), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return { db: o.db, adb: new NodeADb(o.db) }; };

const ph = open('ph.db'); const pc = open('pc.db');
const store = memoryStore();
const phone = () => syncOnce(ph.adb, { device: 'android', peer: 'pc', store });
const computer = () => syncOnce(pc.adb, { device: 'pc', peer: 'android', store });
const status = (side: { db: { prepare: (s: string) => { get: () => unknown } } }): string => (side.db.prepare('SELECT status FROM repairs WHERE id = 1').get() as { status: string }).status;
const applied = (): number | null => (pc.db.prepare("SELECT applied_through FROM sync_peer WHERE peer = 'android'").get() as { applied_through: number | null } | undefined)?.applied_through ?? null;

// the phone creates the repair, the PC takes it: now both hold the same row and the phone's packet stays in the folder
ph.db.prepare("INSERT INTO customers (name, phone) VALUES ('محمد','0100')").run();
ph.db.prepare("INSERT INTO repairs (repair_number, device_code, code_number, customer_id, labor_cost, total, status, problem) VALUES (1,'DV-0001',1,1,50000,50000,'in_repair','شاشة')").run();
await phone(); await computer();
check('the repair reached the PC', status(pc) === 'in_repair' && status(ph) === 'in_repair', `pc=${status(pc)} phone=${status(ph)}`);
check('and the PC remembers how far into the phone journal it applied', (applied() ?? -1) > 0, `applied_through=${applied()}`);

// his edit on the PC, the phone takes it and confirms it — the state where his own change is the agreed one
pc.db.prepare("UPDATE repairs SET status = 'ready' WHERE id = 1").run();
const sent = await computer();
check('the PC sends his change', sent.sent > 0, `sent=${sent.sent}`);
const took = await phone();
check('the phone applies it', status(ph) === 'ready' && took.applied?.updated.repairs === 1, `phone=${status(ph)} updated=${JSON.stringify(took.applied?.updated)}`);
const acked = await computer();
check('the phone confirms it back', acked.acknowledged > 0, `acked=${acked.acknowledged} rebaselined=${acked.rebaselined}`);
check('and the PC still holds the value he set, not the one still sitting in the phone packet', status(pc) === 'ready', `pc=${status(pc)}`);

// the packet was not applied a second time, so nothing was reported as arriving again
check('the stale packet is not read a second time', (acked.applied?.updated.repairs ?? 0) === 0 && (acked.applied?.inserted.repairs ?? 0) === 0, JSON.stringify(acked.applied));

// and two more exchanges with nothing new leave both sides exactly where they are
await computer(); await phone(); await computer();
check('nothing moves on further exchanges', status(pc) === 'ready' && status(ph) === 'ready', `pc=${status(pc)} phone=${status(ph)}`);

// a real change on the phone still travels: the packet advances, so it is read
ph.db.prepare("UPDATE repairs SET problem = 'بطارية' WHERE id = 1").run();
const phSent = await phone();
check('the phone sends its own new change', phSent.sent > 0, `sent=${phSent.sent}`);
const got = await computer();
check('the PC applies it', (got.applied?.updated.repairs ?? 0) === 1, JSON.stringify(got.applied?.updated));
check('and keeps the status it had', status(pc) === 'ready', `pc=${status(pc)}`);
check('the applied marker moved with the packet', (applied() ?? -1) >= (phSent.packet?.throughSeq ?? 0), `applied_through=${applied()} phone throughSeq=${phSent.packet?.throughSeq}`);

// a phone that comes back as a different journal is read from the start again, not skipped by a marker from the old one
ph.db.prepare("UPDATE sync_state SET instance = 'a-new-phone-journal' WHERE id = 1").run();
ph.db.prepare("UPDATE repairs SET notes = 'اتصل قبل الظهر' WHERE id = 1").run();
await phone(); const afterReset = await computer();
check('a reinstalled phone is applied, not skipped', (afterReset.applied?.updated.repairs ?? 0) === 1, JSON.stringify(afterReset.applied?.updated));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
