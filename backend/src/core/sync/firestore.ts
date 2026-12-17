/**
 * The exchange over the queue: publish what this device changed, apply what the other device published.
 *
 * Everything that decides what a row MEANS stays where it was: the merge, the questions, the deferred money, the duplicate
 * detection. This file only moves rows in and out of Firestore in order, and remembers how far it got.
 */
import type { ADb } from '../database/adb';
import { isSynced } from './transport';
import { ensureInstance } from './instance';
import { attachRefUids } from './refUids';
import { markSent, pendingChanges } from '../database/changeLog';
import { applyRemoteDelete } from './merge';
import { retryRejected } from './conflicts';
import { applyMergeBundle, holdRejected, isConnectionFailure, MERGE_ORDER, POLYMORPHIC, snapshotOf, type MergeResult, type MergeTable, type Row } from './merge';
import type { ChangeDocument, FirestoreClient } from './firestoreClient';

/** One journal entry that could not go this run: it stays queued and the run names it. */
export interface PublishFailure { tbl: string; rowId: number; why: string }

export interface FirestoreRunSummary {
  sent: number;
  received: number;
  applied: MergeResult | null;
  /** documents read this run */
  read: number;
  /** entries that could not go: still queued, and named so the run can say so */
  failed: PublishFailure[];
}

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;

/**
 * The rows a change points at, one hop, so the other device can rewrite the references instead of holding the row aside as
 * a missing reference. They travel every time: the other device needs to know that OUR id for the customer is ITS row,
 * which is only learned by seeing the row. It costs a few small documents per change and it is the difference between a
 * repair that lands and a repair that becomes a question about a customer nobody can find.
 */
async function parentsFor(db: ADb, tbl: string, row: Row, depth = 3): Promise<Array<{ tbl: string; row: Row; uid: string | null }>> {
  const out: Array<{ tbl: string; row: Row; uid: string | null }> = [];
  const seen = new Set<string>();
  const add = async (t: string, id: number, left: number): Promise<void> => {
    const key = `${t}:${id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const parent = await db.get<Row>(`SELECT * FROM ${quote(t)} WHERE id = ?`, id);
    if (!parent) return;
    const uid = (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', t, id))?.uid ?? null;
    // the parent's OWN parents go first, so applying them in order resolves every reference before the child needs it:
    // an item points at a category, and without that the item cannot be mapped and the child becomes a false question
    if (left > 0) {
      for (const fk of await db.all<{ table: string; from: string }>(`PRAGMA foreign_key_list(${quote(t)})`)) {
        const value = parent[fk.from];
        if (value !== null && value !== undefined) await add(fk.table, Number(value), left - 1);
      }
    }
    out.push({ tbl: t, row: parent, uid });
  };
  for (const fk of await db.all<{ table: string; from: string }>(`PRAGMA foreign_key_list(${quote(tbl)})`)) {
    const value = row[fk.from];
    if (value !== null && value !== undefined) await add(fk.table, Number(value), depth - 1);
  }
  const poly = POLYMORPHIC[tbl];
  if (poly) {
    const target = poly.tables[String(row[poly.typeColumn] ?? '')];
    const value = row.ref_id;
    if (target && value !== null && value !== undefined) await add(target, Number(value), depth - 1);
  }
  return out;
}

/** The row as the other device must receive it: its own id, its uid, and whether the owner already settled it. */
async function outgoing(db: ADb, tbl: string, rowId: number): Promise<{ row: Row | null; uid: string | null; agreed: boolean }> {
  const row = await db.get<Row>(`SELECT * FROM ${quote(tbl)} WHERE id = ?`, rowId);
  if (!row) return { row: null, uid: null, agreed: false };      // the row is gone: it travels as a delete notice
  const uid = (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', tbl, rowId))?.uid ?? null;
  const agreed = !!(await db.get<{ x: number }>('SELECT 1 AS x FROM sync_agreed WHERE tbl = ? AND local_id = ?', tbl, rowId));
  return { row, uid, agreed };
}

/**
 * Publish every pending journal entry as one document, in journal order, and only then mark it sent.
 * The document id is `<device>_<instance>_<seq>`: a retry after a network failure overwrites the same document instead of
 * adding a second copy of the same change, so a flaky connection cannot duplicate money. The instance is what makes a
 * sequence number mean something: a fresh install or a restore starts again at 1, and without it those entries sit below
 * the peer's cursor forever while the card shows sync working.
 */
export async function publishPending(db: ADb, client: FirestoreClient, device: string, budgetMs = 8000, failed: PublishFailure[] = []): Promise<number> {
  // Only the tables the shop shares. The journal also records local-only rows (settings, the activity log, technicians and
  // their PIN hashes); publishing them would put a technician's pin_hash in the shop's queue for no reason at all.
  const entries = (await pendingChanges(db, 200)).filter((e) => isSynced(e.tbl));
  if (!entries.length) return 0;
  const instance = await ensureInstance(db);
  const done: number[] = [];
  const until = Date.now() + budgetMs;
  for (const e of entries) {
    let out: { row: Row | null; uid: string | null; agreed: boolean };
    let doc: ChangeDocument;
    try {
      out = await outgoing(db, e.tbl, e.rowId);
      if (out.row) out.row = await attachRefUids(db, e.tbl, out.row);
      const parents = out.row ? await parentsFor(db, e.tbl, out.row) : [];
      doc = {
        id: `${device}_${instance}_${e.seq}`, instance, seq: e.seq, device, tbl: e.tbl, rowId: e.rowId,
        op: out.row ? e.op : 'delete', at: e.at,
        row: out.row ? JSON.stringify(out.row) : null, uid: out.uid, agreed: out.agreed, parents: JSON.stringify(parents),
      };
    } catch (err) {
      // Reading one row out of this device failed. The entry stays queued (it is not marked sent) and the rest of the
      // batch still goes; the run reports it by name instead of dying as «خطأ داخلي في قاعدة البيانات».
      failed.push({ tbl: e.tbl, rowId: e.rowId, why: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (Date.now() > until && done.length) { /* out of time: the rest goes on the next run, in order */ break; }
    try {
      await client.publish(doc);
    } catch (err) {
      // One document the queue refused (too large, a value Firestore will not take). Same rule: report it, keep it
      // waiting, and let the rest of the batch through.
      failed.push({ tbl: e.tbl, rowId: e.rowId, why: err instanceof Error ? err.message : String(err) });
      continue;
    }
    // A row that has never been agreed gets its baseline here, exactly as the file transport did when it built a packet:
    // without it the other device's echo of our own row comes back looking like a change and turns into a question.
    // An existing baseline is the last state both devices agreed on and is never overwritten.
    if (out.row) {
      await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO NOTHING',
        e.tbl, e.rowId, snapshotOf(out.row));
    }
    done.push(e.seq);
  }
  await markSent(db, done);
  return done.length;
}

/**
 * Where this device got to in the other device's queue — one position per JOURNAL, not one per device. A restored
 * database starts its sequence again at 1, so a single number would hide everything the new journal writes.
 */
export async function readCursor(db: ADb, peer: string, instance?: string): Promise<number | null> {
  if (instance !== undefined) {
    return (await db.get<{ seq: number }>('SELECT seq FROM sync_cursor WHERE peer = ? AND instance = ?', peer, instance))?.seq ?? null;
  }
  // no journal named: the position in the one read most recently, which is what "where did we get to" means to a caller
  return (await db.get<{ seq: number }>('SELECT seq FROM sync_cursor WHERE peer = ? ORDER BY at DESC LIMIT 1', peer))?.seq ?? null;
}

async function writeCursor(db: ADb, peer: string, instance: string, seq: number): Promise<void> {
  await db.run(`INSERT INTO sync_cursor (peer, instance, seq, at) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                ON CONFLICT(peer, instance) DO UPDATE SET seq = excluded.seq, at = excluded.at`, peer, instance, seq);
  await db.run(`INSERT INTO sync_remote (device, last_seen_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
                ON CONFLICT(device) DO UPDATE SET last_seen_at = excluded.last_seen_at`, peer);
}

/**
 * Which local row this document is about, if it is one we already have. The uid is the reliable key across devices; the
 * remote id is the fallback for a row that arrived before uids were recorded.
 */
async function localIdOf(db: ADb, tbl: string, uid: string | null, remoteId: number): Promise<number | null> {
  if (uid) {
    const byUid = await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', tbl, uid);
    if (byUid) return byUid.local_id;
  }
  const mapped = await db.get<{ local_id: number }>('SELECT local_id FROM id_map WHERE tbl = ? AND remote_id = ?', tbl, remoteId);
  return mapped?.local_id ?? null;
}

/** Apply the other device's documents after our cursor, one at a time, through the same merge the files used. */
export async function applyRemote(db: ADb, client: FirestoreClient, peer: string, limit = 200): Promise<{ read: number; applied: MergeResult | null }> {
  // Which journals to read: the one the peer says it is on now, plus any it was on before that we already read from — so a
  // reinstall does not strand the rest of the old journal. The current one is read LAST, because it describes the present.
  const current = (await client.deviceInfo(peer))?.instance ?? '';
  const known = await db.all<{ instance: string }>('SELECT instance FROM sync_cursor WHERE peer = ?', peer);
  const journals: string[] = [];
  for (const k of known) if (k.instance !== current && !journals.includes(k.instance)) journals.push(k.instance);
  journals.push(current);
  const total: MergeResult = { inserted: {}, updated: {}, deduped: {}, unchanged: 0, conflicts: [], skipped: [], deferred: [] };
  let read = 0;
  for (const journal of journals) {
    const docs = await client.changes(peer, journal || null, await readCursor(db, peer, journal), limit);
    read += docs.length;
    const one = await applyDocuments(db, peer, docs);
    for (const [k, v] of Object.entries(one.inserted)) total.inserted[k] = (total.inserted[k] ?? 0) + v;
    for (const [k, v] of Object.entries(one.updated)) total.updated[k] = (total.updated[k] ?? 0) + v;
    for (const [k, v] of Object.entries(one.deduped)) total.deduped[k] = (total.deduped[k] ?? 0) + v;
    total.unchanged += one.unchanged;
    total.conflicts.push(...one.conflicts);
    total.skipped.push(...one.skipped);
    total.deferred.push(...one.deferred);
    if (one.rejected?.length) total.rejected = [...(total.rejected ?? []), ...one.rejected];
  }
  await retryRejected(db, peer);
  return { read, applied: read ? total : null };
}

/**
 * Apply a list of change documents, in order, through the same merge the files used. Shared by the REST drain and by the
 * listener, so a change that arrives by either path is applied by exactly the same code — and only once, because the cursor
 * and the per-row journal position move as each document is applied.
 */
export async function applyDocuments(db: ADb, peer: string, docs: ChangeDocument[]): Promise<MergeResult> {
  const total: MergeResult = { inserted: {}, updated: {}, deduped: {}, unchanged: 0, conflicts: [], skipped: [], deferred: [], rejected: [] };
  for (const d of docs) {
    const instance = d.instance || '';
    if (!d.tbl) { await writeCursor(db, peer, instance, d.seq); continue; }
    // an old version of a row we have already moved past must never come back as a question: the queue is ordered, and this
    // row remembers how far into THAT JOURNAL we got — the same number from a different journal means nothing
    const known = await localIdOf(db, d.tbl, d.uid, d.rowId);
    if (known !== null) {
      const seen = await db.get<{ peer: string | null; peer_instance: string | null; peer_seq: number | null }>(
        'SELECT peer, peer_instance, peer_seq FROM sync_row WHERE tbl = ? AND local_id = ?', d.tbl, known);
      if (seen?.peer === peer && (seen.peer_instance ?? '') === instance && (seen.peer_seq ?? -1) >= d.seq) {
        await writeCursor(db, peer, instance, d.seq); continue;
      }
    }
    try {
    if (d.op === 'delete' || !d.row) {
      // The row is gone on the other device. A row this one never had, or never touched, is deleted here too without a
      // question; only a row he changed here is reported, because that is work of his the deletion would undo.
      await applyRemoteDelete(db, d.tbl as MergeTable, d.rowId, known);
    } else {
      const row = JSON.parse(d.row) as Row;
      // the rows it points at go first, so its references can be translated
      for (const p of JSON.parse(d.parents || '[]') as Array<{ tbl: string; row: Row; uid: string | null }>) {
        if (!p?.tbl || !p.row) continue;
        await applyMergeBundle(db, { from: peer, rows: { [p.tbl]: [{ ...p.row, __uid: p.uid, __agreed: 0 }] } } as Parameters<typeof applyMergeBundle>[1]);
        // His rule: if the item does not exist on the other device, it is FORCED onto it with the movement, not refused.
        // The only thing that can refuse an item is its unique code, and the code is not stock — so it is dropped and the
        // item lands, which lets the movement that carries the real quantity land too.
        if (p.tbl === 'items' && p.row.internal_code) {
          const landed = await localIdOf(db, 'items', p.uid, Number(p.row.id));
          if (landed === null) {
            await applyMergeBundle(db, { from: peer, rows: { items: [{ ...p.row, internal_code: null, __uid: p.uid, __agreed: 0 }] } } as Parameters<typeof applyMergeBundle>[1]);
            // the question about that item is answered by the row having landed
            await db.run(`UPDATE sync_conflict SET resolved_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), resolution = 'remote'
                          WHERE tbl = 'items' AND remote_id = ? AND resolved_at IS NULL`, Number(p.row.id));
            // The code is settled here, once: this device's row deliberately has no code, so the other device's version of it
            // must not come back as a question about the item on every later exchange. (The snapshot is built the way the
            // merge builds it for an incoming row: no id, no trigger-derived columns, no deleted_at.)
            const forced = await localIdOf(db, 'items', p.uid, Number(p.row.id));
            if (forced !== null) {
              const local = await db.get<Row>('SELECT * FROM items WHERE id = ?', forced);
              if (local) {
                await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')',
                  'items', forced, snapshotOf(local));
                const shaped: Row = {};
                for (const [k, v] of Object.entries(p.row)) if (k !== 'id' && k !== 'deleted_at' && k !== 'quantity' && k !== 'usage_count') shaped[k] = v;
                await db.run('INSERT INTO sync_agreed (tbl, local_id, rejected) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO UPDATE SET at = strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\'), rejected = excluded.rejected',
                  'items', forced, snapshotOf(shaped));
              }
            }
          }
        }
      }
      const bundle = { from: peer, rows: { [d.tbl]: [{ ...row, __uid: d.uid, __agreed: d.agreed ? 1 : 0 }] } } as Parameters<typeof applyMergeBundle>[1];
      const one = await applyMergeBundle(db, bundle);
      for (const [k, v] of Object.entries(one.inserted)) total.inserted[k] = (total.inserted[k] ?? 0) + v;
      for (const [k, v] of Object.entries(one.updated)) total.updated[k] = (total.updated[k] ?? 0) + v;
      for (const [k, v] of Object.entries(one.deduped)) total.deduped[k] = (total.deduped[k] ?? 0) + v;
      total.unchanged += one.unchanged;
      total.conflicts.push(...one.conflicts);
      total.skipped.push(...one.skipped);
      total.deferred.push(...one.deferred);
      if (one.rejected?.length) total.rejected = [...(total.rejected ?? []), ...one.rejected];
    }
    } catch (e) {
      // ONE document. The bundle files a refused row itself; this is for everything around it — reading the row, the rows it
      // points at, the bookkeeping. Anything that is not the connection failing is about this document, so it is filed with
      // his words, the cursor moves past it, and the listener keeps running. Before this the listener stopped on every tick
      // («المستمع واقف: خطأ داخلي في قاعدة البيانات») while the documents around the bad one still applied.
      if (isConnectionFailure(e)) throw e;
      const raw = e instanceof Error ? e.message : String(e);
      const row = d.row ? (JSON.parse(d.row) as Row) : {};
      const detail = await holdRejected(db, { tbl: d.tbl as MergeTable, remoteId: d.rowId, peer, row, message: raw })
        .catch(() => `${d.tbl}#${d.rowId}: ${raw}`);
      total.rejected = [...(total.rejected ?? []), { tbl: d.tbl, remoteId: d.rowId, why: detail }];
    }
    const applied = await localIdOf(db, d.tbl, d.uid, d.rowId);
    if (applied !== null) {
      await db.run('UPDATE sync_row SET peer = ?, peer_instance = ?, peer_seq = ? WHERE tbl = ? AND local_id = ?',
        peer, instance, d.seq, d.tbl, applied);
    }
    // the cursor moves per document, so a crash halfway through re-reads only what it had not applied. A row the database
    // refused does not get here as an exception: applyMergeBundle catches it per row, files it with his words, and moves on,
    // so one bad row never holds the rest of this device's queue hostage.
    await writeCursor(db, peer, instance, d.seq);
  }
  return total;
}

/** Register this device in the shop, so the other one knows there is something to read. */
export async function announce(db: ADb, client: FirestoreClient, device: string, name: string): Promise<void> {
  // The journal id travels with the announcement: it is how the other device knows to read a new journal from its start
  // instead of continuing past a sequence number that no longer means anything.
  await client.publishDevice(device, { name, at: new Date().toISOString(), instance: await ensureInstance(db) });
}

/** Fold one run's merge result into the running total, so a drained catch-up is reported as one exchange. */
function mergeInto(total: MergeResult | null, one: MergeResult): MergeResult {
  if (!total) return one;
  for (const [k, v] of Object.entries(one.inserted)) total.inserted[k] = (total.inserted[k] ?? 0) + v;
  for (const [k, v] of Object.entries(one.updated)) total.updated[k] = (total.updated[k] ?? 0) + v;
  for (const [k, v] of Object.entries(one.deduped)) total.deduped[k] = (total.deduped[k] ?? 0) + v;
  total.unchanged += one.unchanged;
  total.conflicts.push(...one.conflicts);
  total.skipped.push(...one.skipped);
  total.deferred.push(...one.deferred);
  if (one.rejected?.length) total.rejected = [...(total.rejected ?? []), ...one.rejected];
  return total;
}

/**
 * One exchange: publish ours, then take everything the shop's other devices published. Safe to run as often as he likes.
 * The peers are discovered, not configured: the shop is the account, and every device signed in as that shop is a peer.
 */
/**
 * Local-only marker: this device has already queued the rows it held before the queue existed. Never synced.
 *
 * v2: the seed runs once more, on every device, after the build that made a reference travel with the uid of the row it
 * points at. Rows a device published before that build carried ids the other side could not translate, so they were held
 * as «مفيش مرجع» — fifteen money rows on his computer, and half a ledger on his phone — and the sender had already marked
 * them delivered, so nothing would ever send them again. One more seed re-publishes every row this device created (rows
 * that came FROM the other device are still skipped) with its uid, the other side resolves them, and those questions close
 * by themselves. Nothing to press, nothing to answer.
 */
const SEED_MARK = 'queue_seed_v2';

/**
 * A device that already holds a shop's data must seed the queue for a device that has none.
 *
 * The journal only records changes made after it existed, and `publishPending` sends only entries that are still waiting —
 * so rows created before the queue (or delivered long ago over the old Drive transport, which marks them sent) would never
 * travel. That is exactly why a freshly installed phone stayed empty while the computer held three customers and their
 * devices: nothing was ever queued for them.
 *
 * The first time a device uses the queue, every row of every shared table is queued once as an update, in MERGE_ORDER, so
 * parents go before the rows that point at them. A row that is already waiting is not queued twice. The fact is recorded in
 * `settings` (local only, never shipped), so it happens once per device and never again.
 */
export async function seedQueueOnce(db: ADb, device: string): Promise<number> {
  const mark = `${SEED_MARK}:${device}`;
  if (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', mark)) return 0;
  let queued = 0;
  for (const tbl of MERGE_ORDER) {
    // Never a row that CAME from the other device: a row this device received is already known there, and queueing it here
    // sent his computer's own data straight back at it («دي أصلاً بيانات الكومبيوتر، ليه يبعتها تاني»). A row that arrived has
    // a row in id_map (the remote id it was mapped from); a row he created on this device has none, and that is exactly the
    // row the seed exists for.
    const r = await db.run(
      `INSERT INTO change_log (tbl, row_id, op, actor)
       SELECT ?, id, 'update', 'seed' FROM ${quote(tbl)}
        WHERE id NOT IN (SELECT row_id FROM change_log WHERE tbl = ? AND sent_at IS NULL AND superseded_at IS NULL)
          AND id NOT IN (SELECT local_id FROM id_map WHERE tbl = ?)`,
      tbl, tbl, tbl);
    queued += r.changes;
  }
  await db.run(`INSERT INTO settings (key, value) VALUES (?, ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    mark, new Date().toISOString());
  return queued;
}

export async function firestoreExchange(db: ADb, client: FirestoreClient, device: string, peers?: string[]): Promise<FirestoreRunSummary> {
  await announce(db, client, device, device);
  // the first exchange on a device also queues what it already held, so an empty device can be filled
  await seedQueueOnce(db, device);
  // A device that was off for days must catch up in ONE open, so both directions drain in a loop with a time budget
  // instead of stopping at a single page. Order is preserved because each pass continues from the cursor.
  let sent = 0;
  const failed: PublishFailure[] = [];
  const budget = Date.now() + 15_000;
  for (;;) {
    const n = await publishPending(db, client, device, 6000, failed);
    sent += n;
    if (n === 0 || Date.now() > budget) break;
  }
  const list = peers ?? (await client.devices()).filter((d) => d !== device);
  let read = 0;
  let applied: MergeResult | null = null;
  for (const peer of list) {
    for (;;) {
      const one = await applyRemote(db, client, peer);
      if (one.read === 0 || Date.now() > budget) break;
      read += one.read;
      if (one.applied) applied = mergeInto(applied, one.applied);
    }
  }
  const sum = (m: Record<string, number> | undefined): number => Object.values(m ?? {}).reduce((s, n) => s + n, 0);
  return { sent, received: sum(applied?.inserted) + sum(applied?.updated), applied, read, failed };
}
