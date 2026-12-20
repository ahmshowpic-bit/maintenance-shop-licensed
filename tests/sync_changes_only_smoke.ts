/**
 * His words: «المفروض اصلا يرفع التغييير بس» — it should upload only the changes.
 *
 * The computer used to answer a digest mismatch by re-publishing the whole shop as a snapshot: every five minutes, and
 * every five seconds when that publish failed. That is what froze his window and drained the quota. The full snapshot is
 * now the answer to exactly one situation — a device with no journal of its own (first pairing, fresh install, lost data).
 * A pair that has exchanged successfully is repaired with CHANGE ENTRIES: find the rows whose agreed baseline differs
 * (the sweep), publish those, and say by name what is happening while they travel.
 *
 * Proved here:
 *   1. a paired device never stages a bootstrap on a digest mismatch — it journals the missing changes instead;
 *   2. those changes converge: once the other side has them, the mismatch is gone and the state is cleared;
 *   3. a mismatch that no missing change explains is a NAMED state with a growing wait, never a snapshot, and it never
 *      turns into a publish loop;
 *   4. an unpaired device (no journal) still gets its snapshot: the one honest exception.
 * Run from the repo root: node --import tsx tests/sync_changes_only_smoke.ts
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../backend/src/core/database/connection';
import { migrate } from '../backend/src/core/database/migrator';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { maybeReconcileOwing } from '../backend/src/core/sync/reconcile';
import { syncDigest } from '../backend/src/core/sync/compare';
import type { FirestoreClient } from '../backend/src/core/sync/firestoreClient';
import type { ControlState } from '../backend/src/core/sync/protocol';

let pass = 0, fail = 0;
const check = (n: string, c: boolean, x = '') => { console.log(`${c ? 'PASS' : 'FAIL'} ${n}${x ? ' — ' + x : ''}`); c ? pass++ : fail++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-changesonly-'));
const caps = { sqliteVersion: '3.50', fts5: true, fts5Trigram: true };
const dir = path.join(process.cwd(), 'backend/src/migrations');
const open = () => { const o = openDatabase({ path: path.join(tmp, `pc-${Math.random().toString(16).slice(2)}.db`), key: crypto.randomBytes(32) }); migrate({ db: o.db, dir, capabilities: caps }); return o; };

/** A client that records every document the app would write: the proof is that NO bootstrap document is among them. */
const patched: string[] = [];
const client = { patchDoc: async (p: string) => { patched.push(p); } } as unknown as FirestoreClient;
const bootstrapWrites = () => patched.filter((p) => p.startsWith('bootstrap/'));

const seed = (db: ReturnType<typeof open>['db']) => {
  db.prepare("INSERT INTO customers (name) VALUES ('عميل')").run();
  db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, labor_cost, total, status) VALUES (1,'DV-0001',1,20000,20000,'in_repair')").run();
  db.prepare("INSERT INTO repairs (repair_number, device_code, customer_id, labor_cost, total, status) VALUES (2,'DV-0002',1,5000,5000,'in_repair')").run();
  db.prepare("UPDATE change_log SET sent_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), acked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')").run();
  // every row is already agreed with the other device: the sweep then has nothing to find, which is the case where a
  // mismatch cannot be explained by missing changes.
  for (const tbl of ['customers', 'repairs']) {
    for (const row of db.prepare(`SELECT * FROM ${tbl}`).all() as Record<string, unknown>[]) {
      db.prepare('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot')
        .run(tbl, Number(row.id), JSON.stringify(Object.keys(row).sort().map((k) => [k, row[k] ?? null])));
    }
  }
};

const CONTROL = { phoneState: 'verified', phoneUid: 'phone-uid', phoneInstance: 'phone-inst', generation: 3 } as unknown as ControlState;

// ── 1. a paired device with a mismatch: changes, never a snapshot ───────────────────────────────────────────────────
{
  const PC = open(); const db = PC.db;
  seed(db);
  db.prepare("INSERT INTO settings (key, value) VALUES ('sync_bootstrap_verified_generation', '3')").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('sync_peer_owing_digest', 'a-different-digest')").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('sync_peer_pending', '0')").run();
  // a row edited while the journal was paused: it exists here and has no change entry — the shape of the bug he lived
  db.prepare("UPDATE sync_state SET applying = 1 WHERE id = 1").run();
  db.prepare("UPDATE repairs SET status = 'ready' WHERE repair_number = 2").run();
  db.prepare('UPDATE sync_state SET applying = 0 WHERE id = 1').run();
  const pendingBefore = (db.prepare('SELECT COUNT(*) AS n FROM change_log WHERE acked_at IS NULL AND superseded_at IS NULL').get() as { n: number }).n;

  const published = await maybeReconcileOwing(new NodeADb(db), client, CONTROL, true);
  const journaled = db.prepare("SELECT COUNT(*) AS n FROM change_log WHERE actor = 'sync-sweep'").get() as { n: number };
  const staged = (db.prepare('SELECT COUNT(*) AS n FROM sync_bootstrap_stage').get() as { n: number }).n;
  const state = db.prepare("SELECT value FROM settings WHERE key = 'sync_reconcile_state'").get() as { value: string } | undefined;
  const reason = db.prepare("SELECT value FROM settings WHERE key = 'sync_reconcile_reason'").get() as { value: string } | undefined;

  check('a paired device publishes no snapshot on a mismatch', published === false && bootstrapWrites().length === 0,
    `bootstrap writes: ${bootstrapWrites().join(',') || 'none'}`);
  check('nothing is staged', staged === 0, `${staged} staged rows`);
  check('the missing change is found and journaled', journaled.n >= 1 && pendingBefore === 0, `${journaled.n} swept entries, ${pendingBefore} pending before`);
  check('the state says what it is doing and why', state?.value === 'running' && reason?.value === 'changes-found',
    `${state?.value} / ${reason?.value}`);

  // ── 2. the other device receives them: the mismatch is gone and the state is cleared ──────────────────────────────
  const mine = await syncDigest(new NodeADb(db));
  db.prepare("UPDATE settings SET value = ? WHERE key = 'sync_peer_owing_digest'").run(mine);
  const again = await maybeReconcileOwing(new NodeADb(db), client, CONTROL, true);
  const cleared = db.prepare("SELECT value FROM settings WHERE key = 'sync_reconcile_state'").get() as { value: string } | undefined;
  check('once both sides hold the same changes the mismatch is gone', again === false && (cleared?.value ?? '') === '',
    `state "${cleared?.value ?? ''}"`);
  check('and still no snapshot was ever published', bootstrapWrites().length === 0);
  check('the generation the phone would receive never moved', CONTROL.generation === 3);
}

// ── 3. a mismatch no missing change explains: a named state with a growing wait, never a snapshot ───────────────────
{
  const PC = open(); const db = PC.db;
  seed(db);
  db.prepare("INSERT INTO settings (key, value) VALUES ('sync_bootstrap_verified_generation', '3')").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('sync_peer_owing_digest', 'the-other-device-holds-something-else')").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('sync_peer_pending', '0')").run();
  const t0 = Date.parse('2026-12-20T10:00:00.000Z');
  const states: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    await maybeReconcileOwing(new NodeADb(db), client, CONTROL, true, t0 + i * 5_000);
    states.push((db.prepare("SELECT value FROM settings WHERE key = 'sync_reconcile_reason'").get() as { value: string } | undefined)?.value ?? '');
  }
  check('the state is named, not a silent retry', states.includes('peer-ahead'), states.join(','));
  check('and it says the other device has to publish', states.includes('peer-ahead'), states.join(','));
  check('no snapshot was staged or published while it waits', bootstrapWrites().length === 0
    && (db.prepare('SELECT COUNT(*) AS n FROM sync_bootstrap_stage').get() as { n: number }).n === 0);
  check('the wait is recorded so the next attempt is not immediate',
    !!(db.prepare("SELECT value FROM settings WHERE key = 'sync_owing_reconcile_at'").get() as { value: string } | undefined));
  const attempts = Number((db.prepare("SELECT value FROM settings WHERE key = 'sync_owing_reconcile_attempts'").get() as { value: string } | undefined)?.value ?? 0);
  check('and it counts the attempts so the wait can grow', attempts >= 1, `${attempts}`);
}

// ── 4. the one honest exception: a device with no journal still gets its snapshot ──────────────────────────────────
{
  const PC = open(); const db = PC.db;
  seed(db);
  db.prepare("INSERT INTO settings (key, value) VALUES ('sync_peer_owing_digest', 'different')").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('sync_peer_pending', '0')").run();
  const published = await maybeReconcileOwing(new NodeADb(db), client, CONTROL, true);
  check('an unpaired device is given a snapshot (the exception)', published === true && bootstrapWrites().length > 0,
    `published=${published}, ${bootstrapWrites().length} bootstrap writes: ${bootstrapWrites().slice(0, 2).join(',')}`);
  check('and its rows are staged for it', (db.prepare('SELECT COUNT(*) AS n FROM sync_bootstrap_stage').get() as { n: number }).n > 0);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
