/**
 * Moving one device's changes to the other.
 *
 * The journal (change_log) says what this device wrote since the last exchange; this module turns that into a packet of
 * the rows involved (plus the rows they point at, so the other side can translate every reference), hands it to a
 * packet store, and applies whatever the other device left there. Applying is applyMergeBundle, so the two gates hold
 * here too: a packet applied twice inserts nothing, and a row both devices changed becomes a question for the owner.
 *
 * A packet is only marked delivered when the other device says it applied it (its ack), never when it is merely
 * uploaded: an upload the other side never reads must not lose the change.
 */
import { guardJournalWindow } from './instance';
import type { ADb } from '../database/adb';
import { markSent, pendingChanges, pruneDelivered } from '../database/changeLog';
import { applyMergeBundle, applyRemoteDelete, MERGE_ORDER, POLYMORPHIC, snapshotOf, type MergeResult, type MergeTable, type Row } from './merge';
import { attachRefUids } from './refUids';

export interface SyncPacket {
  v: 1;
  device: string;
  /** which database this journal belongs to: an ack that names a different one is from before a reinstall */
  instance: string;
  at: string;
  /** the last journal entry this packet covers: the other device acks it back, and only then is it marked sent */
  throughSeq: number;
  rows: Partial<Record<MergeTable, Row[]>>;
  /** rows this device deleted for real: named, never silently deleted on the other side */
  deletes: Array<{ tbl: string; rowId: number }>;
}

export interface PacketStore {
  put(name: string, body: string): Promise<void>;
  get(name: string): Promise<string | null>;
}

export interface SyncSummary {
  /** journal entries dropped after delivery (housekeeping, retention 30 days) */
  pruned: number;
  sent: number;
  deletes: number;
  applied: MergeResult | null;
  acknowledged: number;
  /** rows whose agreed baseline moved up because the other device confirmed it applied them */
  rebaselined: number;
  packet: SyncPacket | null;
}

const quote = (s: string): string => `"${s.replace(/"/g, '""')}"`;

/** The Drive writer refuses a body over this; a packet is never built larger than it. */
export const PACKET_MAX_BYTES = 4 * 1024 * 1024;

const encodedBytes = (s: string): number => new TextEncoder().encode(s).length;

/**
 * A row (with the rows it needs) that cannot fit in one packet at all. Thrown instead of sending a packet that leaves a
 * row without its parent, and instead of stalling silently forever: the run reports it and the owner sees it.
 */
export class PacketTooLargeError extends Error {
  constructor(readonly detail: { tbl: string; rowId: number; bytes: number; cap: number }) {
    super('PACKET_TOO_LARGE');
    this.name = 'PacketTooLargeError';
  }
}
const SYNCED = new Set<string>(MERGE_ORDER);

/** Tables this device keeps to itself (settings, activity log, photos) are never shipped. */
export const isSynced = (tbl: string): boolean => SYNCED.has(tbl);

const packetName = (device: string): string => `sync/packet-${device}.json`;
const ackName = (device: string): string => `sync/ack-${device}.json`;

/**
 * What to send: every pending journal entry, the row it names, and the rows that row points at. Parents are followed
 * one hop at a time so a repair arrives with its customer and an item with its category, which is what lets the other
 * device rewrite the references instead of holding the row aside.
 */
export async function buildPacket(db: ADb, device: string, opts: { limit?: number; maxBytes?: number; peer?: string } = {}): Promise<SyncPacket | null> {
  // Before deciding there is nothing to send: a journal window left open by a run that died is closed here, and the
  // rows recorded while it was open are journaled again. Without this the packet is empty and the work is lost in a way
  // no screen shows.
  await guardJournalWindow(db).catch(() => ({ cleared: false, since: null, journaled: 0 }));
  const entries = await pendingChanges(db, opts.limit ?? 500);
  if (!entries.length) return null;
  const instance = (await db.get<{ instance: string | null }>('SELECT instance FROM sync_state WHERE id = 1'))?.instance
    ?? 'unknown';
  const cap = opts.maxBytes ?? PACKET_MAX_BYTES;
  // rows the other device came back not knowing about (a restore or reinstall) have to travel again with their parents
  const since = opts.peer
    ? (await db.get<{ reset_at: string | null }>('SELECT reset_at FROM sync_peer WHERE peer = ?', opts.peer))?.reset_at ?? null
    : null;

  // A packet is a PREFIX of the pending journal, and a row always travels with the rows it points at. So a packet that
  // would be too large is made smaller by dropping whole entries from its END, never by dropping a parent: the batch is
  // rebuilt for a shorter prefix until it fits. `throughSeq` is the last entry of the prefix that was actually kept.
  let keep = entries.length;
  for (;;) {
    const kept = entries.slice(0, keep);
    const built = await collectRows(db, kept, since);
    const packet: SyncPacket = {
      v: 1, device, instance, at: new Date().toISOString(),
      throughSeq: kept[kept.length - 1]!.seq, rows: built.rows, deletes: built.deletes,
    };
    if (encodedBytes(JSON.stringify(packet)) <= cap) return packet;
    if (keep === 1) {
      // One entry, with everything it needs, is already over the cap. Sending part of it would apply a row without its
      // parent, and retrying would stall forever: fail loudly and name the row.
      const biggest = biggestRow(built.rows, built.deletes, cap);
      throw new PacketTooLargeError(biggest);
    }
    keep = Math.max(1, Math.min(keep - 1, Math.floor(keep * 0.8)));
  }
}

/** The row that is most responsible for a batch not fitting, so the message can name it. */
function biggestRow(rows: SyncPacket['rows'], deletes: SyncPacket['deletes'], cap: number): { tbl: string; rowId: number; bytes: number; cap: number } {
  let worst = { tbl: deletes[0]?.tbl ?? 'unknown', rowId: deletes[0]?.rowId ?? 0, bytes: 0, cap };
  for (const [tbl, list] of Object.entries(rows)) {
    for (const row of list ?? []) {
      const bytes = encodedBytes(JSON.stringify(row));
      if (bytes > worst.bytes) worst = { tbl, rowId: Number(row.id), bytes, cap };
    }
  }
  return worst;
}

/** The rows a batch needs: the entries themselves, plus every row they point at, followed one hop at a time. */
async function collectRows(db: ADb, entries: Array<{ seq: number; tbl: string; rowId: number }>, since: string | null = null): Promise<{ rows: SyncPacket['rows']; deletes: SyncPacket['deletes'] }> {
  const rows = new Map<string, Map<number, Row>>();
  const deletes: SyncPacket['deletes'] = [];
  const seen = new Set<string>();
  const queue: Array<{ tbl: string; rowId: number }> = entries.map((e) => ({ tbl: e.tbl, rowId: e.rowId }));
  // A row the other device already acknowledged does not have to travel again just because a new row points at it.
  // That keeps a large parent from making every later packet too big; if the other side ever lost its copy, the child
  // arrives as a missing reference and becomes a question rather than a silent loss.
  const delivered = async (tbl: string, rowId: number): Promise<boolean> => {
    const r = await db.get<{ sent: number; pending: number; last: string | null }>(
      `SELECT SUM(CASE WHEN sent_at IS NOT NULL OR superseded_at IS NOT NULL THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN sent_at IS NULL AND superseded_at IS NULL THEN 1 ELSE 0 END) AS pending,
              MAX(sent_at) AS last
       FROM change_log WHERE tbl = ? AND row_id = ?`, tbl, rowId);
    // after the other device lost track of its ids, only a delivery from after that moment counts
    const fresh = !since || (!!r?.last && r.last >= since);
    return fresh && (r?.sent ?? 0) > 0 && (r?.pending ?? 0) === 0;
  };
  const need = async (tbl: string, rowId: number): Promise<void> => {
    if (await delivered(tbl, rowId)) return;
    queue.push({ tbl, rowId });
  };

  while (queue.length) {
    const next = queue.shift()!;
    if (!SYNCED.has(next.tbl)) continue;
    const key = `${next.tbl}:${next.rowId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const row = await db.get<Row>(`SELECT * FROM ${quote(next.tbl)} WHERE id = ?`, next.rowId);
    if (!row) { deletes.push({ tbl: next.tbl, rowId: next.rowId }); continue; }
    const uid = await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', next.tbl, next.rowId);
    const agreed = await db.get<{ x: number }>('SELECT 1 AS x FROM sync_agreed WHERE tbl = ? AND local_id = ?', next.tbl, next.rowId);
    if (!rows.has(next.tbl)) rows.set(next.tbl, new Map());
    rows.get(next.tbl)!.set(next.rowId, await attachRefUids(db, next.tbl, { ...row, __uid: uid?.uid ?? null, ...(agreed ? { __agreed: 1 } : {}) }));
    // A row that has never been agreed gets a baseline here, so a change the other device makes from now on is an
    // ordinary apply. An EXISTING baseline is the last state both devices agreed on and is never overwritten here:
    // doing that would claim agreement on an edit the other device has not seen, and its own edit would then overwrite
    // ours without ever asking him.
    await db.run('INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?) ON CONFLICT(tbl, local_id) DO NOTHING',
      next.tbl, next.rowId, snapshotOf(row));
    for (const fk of await db.all<{ table: string; from: string }>(`PRAGMA foreign_key_list(${quote(next.tbl)})`)) {
      const value = row[fk.from];
      if (value !== null && value !== undefined && SYNCED.has(fk.table)) await need(fk.table, Number(value));
    }
    const poly = POLYMORPHIC[next.tbl];
    if (poly) {
      const target = poly.tables[String(row[poly.typeColumn] ?? '')];
      const value = row.ref_id;
      if (target && value !== null && value !== undefined) await need(target, Number(value));
    }
  }

  const out: SyncPacket['rows'] = {};
  for (const tbl of MERGE_ORDER) {
    const found = rows.get(tbl);
    if (found?.size) out[tbl] = [...found.values()];
  }
  return { rows: out, deletes };
}

/**
 * Apply what the other device sent. A delete it reports is a TOMBSTONE decided by the same clock as every other row
 * (applyRemoteDelete) — the same rule the queue transport follows, because the rule is about his data, not about which
 * pipe carried it. A row he changed here after that deletion keeps his work; nothing is asked.
 */
export async function applyPacket(db: ADb, packet: SyncPacket): Promise<MergeResult> {
  const result = await applyMergeBundle(db, { from: packet.device, rows: packet.rows });
  for (const d of packet.deletes ?? []) {
    const mapped = await db.get<{ local_id: number }>('SELECT local_id FROM id_map WHERE tbl = ? AND remote_id = ?', d.tbl, d.rowId);
    const what = await applyRemoteDelete(db, d.tbl as MergeTable, d.rowId, mapped?.local_id ?? null);
    result.skipped.push({ tbl: d.tbl, remoteId: d.rowId, why: what === 'applied' ? 'deleted on the other device' : 'deleted on the other device, older copy kept' });
  }
  return result;
}

/**
 * Remembers which journal the other device was on. When it comes back on a different one (reinstall, restore), the id
 * translations learned for its old journal are meaningless: a numeric id could name a different row now. They are
 * dropped and re-learned; the content baselines are kept, because they describe rows, not ids.
 */
export async function notePeerInstance(db: ADb, peer: string, instance: string | null | undefined): Promise<{ reset: boolean }> {
  if (!instance) return { reset: false };
  const known = await db.get<{ instance: string }>('SELECT instance FROM sync_peer WHERE peer = ?', peer);
  if (known && known.instance !== instance) {
    // The maps are kept: a restore or a reinstall comes back with the same rows, so the translations we learned are
    // still the right ones. If it ever comes back as a DIFFERENT shop, the row's uid does not match and its content does
    // not match the snapshot we hold, so it arrives as a question for him rather than an overwrite.
    // a different journal: what we had applied of the old one says nothing about the new one
    await db.run(`INSERT INTO sync_peer (peer, instance, at, reset_at, applied_through) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'), NULL)
                  ON CONFLICT(peer) DO UPDATE SET instance = excluded.instance, at = excluded.at, reset_at = excluded.reset_at, applied_through = NULL`, peer, instance);
    return { reset: true };
  }
  await db.run('INSERT INTO sync_peer (peer, instance, at) VALUES (?, ?, strftime(\'%Y-%m-%dT%H:%M:%fZ\',\'now\')) ON CONFLICT(peer) DO UPDATE SET instance = excluded.instance, at = excluded.at', peer, instance);
  return { reset: false };
}

/**
 * What the other device says back about the packet it just applied. `held` lists the rows it did NOT apply (a question,
 * a row waiting on a reference, a row the owner already settled), named by the ids the packet carried. An ack written
 * by a build that predates it has no `held`, and then no baseline moves: the older behaviour, never a worse one.
 */
export interface AckBody {
  throughSeq?: number;
  instance?: string;
  at?: string;
  held?: Array<{ tbl: string; remoteId: number }>;
}

/**
 * The other device has these entries now. For every row it actually applied, the row as it stands here is the state the
 * two devices agree on, so the baseline moves up to it. Without that the baseline stays one local edit behind, and the
 * NEXT change from the other side to the same row looks like "both of us changed it" and becomes a question instead of
 * an apply — the repair status that never arrived.
 *
 * A row with anything still waiting to be sent is left alone: that change has not been agreed yet, and moving the
 * baseline over it would let the other device overwrite it without asking.
 */
export async function advanceBaselines(db: ADb, entries: Array<{ tbl: string; rowId: number }>, held: AckBody['held']): Promise<number> {
  if (!Array.isArray(held)) return 0;                       // an ack from an older build: behave exactly as before
  const heldKeys = new Set(held.map((h) => `${h.tbl}:${h.remoteId}`));
  const done = new Set<string>();
  let moved = 0;
  for (const e of entries) {
    const key = `${e.tbl}:${e.rowId}`;
    if (done.has(key) || heldKeys.has(key)) continue;
    done.add(key);
    const still = await db.get<{ x: number }>(
      'SELECT 1 AS x FROM change_log WHERE tbl = ? AND row_id = ? AND sent_at IS NULL AND superseded_at IS NULL LIMIT 1', e.tbl, e.rowId);
    if (still) continue;
    const row = await db.get<Row>(`SELECT * FROM ${quote(e.tbl)} WHERE id = ?`, e.rowId);
    if (!row) continue;                                     // deleted here since: nothing to agree on
    await db.run(`INSERT INTO sync_row (tbl, local_id, snapshot) VALUES (?, ?, ?)
                  ON CONFLICT(tbl, local_id) DO UPDATE SET snapshot = excluded.snapshot, synced_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      e.tbl, e.rowId, snapshotOf(row));
    moved++;
  }
  return moved;
}

/**
 * One exchange with the other device: take its ack, apply its packet, ack it back, then leave this device's packet for
 * it. Safe to run as often as you like; running it twice in a row sends nothing the second time.
 */
/**
 * One exchange per database at a time. Two runs on the same database would both read the journal and both apply the same
 * packet; the second call joins the one already running instead. (The journal window, the ack and the packet are all
 * shared state: this is not optional.)
 */
const inFlight = new WeakMap<ADb, Promise<SyncSummary>>();

export async function syncOnce(db: ADb, opts: { device: string; peer: string; store: PacketStore; maxBytes?: number }): Promise<SyncSummary> {
  const running = inFlight.get(db);
  if (running) return running;
  const run = syncOnceUnlocked(db, opts).finally(() => { inFlight.delete(db); });
  inFlight.set(db, run);
  return run;
}

async function syncOnceUnlocked(db: ADb, opts: { device: string; peer: string; store: PacketStore; maxBytes?: number }): Promise<SyncSummary> {
  const { device, peer, store } = opts;
  const summary: SyncSummary = { pruned: 0, sent: 0, deletes: 0, applied: null, acknowledged: 0, rebaselined: 0, packet: null };

  // 1. the other device says it applied our entries: those can stop being pending
  const ack = await store.get(ackName(device));
  if (ack) {
    const parsed = JSON.parse(ack) as AckBody;
    const mine = (await db.get<{ instance: string | null }>('SELECT instance FROM sync_state WHERE id = 1'))?.instance;
    // an ack for a different database (before a reinstall) says nothing about this journal
    const sameJournal = !parsed.instance || !mine || parsed.instance === mine;
    if (sameJournal) {
      const through = Number(parsed.throughSeq ?? 0);
      const entries = (await pendingChanges(db, 5000)).filter((e) => e.seq <= through);
      summary.acknowledged = await markSent(db, entries.map((e) => e.seq));
      summary.rebaselined = await advanceBaselines(db, entries, parsed.held);
    }
  }

  // delivered entries are kept for a while (so a late ack still matches) and then dropped: the journal must not grow
  // for ever on a shop that syncs every day.
  summary.pruned = await pruneDelivered(db);
  // a settled row stops carrying the mark once nothing about it is waiting to be sent
  await db.run(`DELETE FROM sync_agreed WHERE NOT EXISTS (
    SELECT 1 FROM change_log c WHERE c.tbl = sync_agreed.tbl AND c.row_id = sync_agreed.local_id AND c.sent_at IS NULL AND c.superseded_at IS NULL)`);

  // 2. take its packet, apply it, and tell it how far we got
  const theirs = await store.get(packetName(peer));
  if (theirs) {
    const packet = JSON.parse(theirs) as SyncPacket;
    // how far into the other device's journal this database has already applied, and which journal that was
    const known = await db.get<{ instance: string; applied_through: number | null }>('SELECT instance, applied_through FROM sync_peer WHERE peer = ?', peer);
    // the other device may have come back as a different journal since we last heard from it
    await notePeerInstance(db, peer, packet.instance);
    const applied = known && packet.instance && known.instance === packet.instance ? Number(known.applied_through ?? -1) : -1;
    if (packet.throughSeq <= applied) {
      // The packet still sitting in the folder is the one we already applied: it stays there until the other device has
      // something new to send. Reading it again would take the OLD version of rows this device has since changed — and
      // once the other device has confirmed one of those changes, the baseline IS that change, so the old version would
      // be applied as if it were new and his own confirmed edit would be undone. It carries nothing new: any change of
      // theirs advances that number. The ack is still refreshed below, so a run that applied this packet and died before
      // acknowledging is recovered instead of leaving the other device waiting for ever.
      summary.applied = { inserted: {}, updated: {}, deduped: {}, unchanged: 0, conflicts: [], skipped: [], deferred: [] };
    } else {
      summary.applied = await applyPacket(db, packet);
      await db.run('UPDATE sync_peer SET applied_through = ? WHERE peer = ?', packet.throughSeq, peer);
    }
    // the rows we did NOT apply (a question, a row waiting on a reference, a row the owner already settled):
    // the sender may advance its baseline for everything else, and must leave these alone
    // a payment waiting for its repair's answer is held too: the other device keeps it unsent, so if anything happens to
    // this database before he answers, the money is still on its way instead of existing only here
    const held = [...(summary.applied?.conflicts ?? []).map((c) => ({ tbl: c.tbl, remoteId: c.remoteId })),
      ...(summary.applied?.waiting ?? []).map((w) => ({ tbl: w.tbl, remoteId: w.remoteId })),
      ...(summary.applied?.skipped ?? []).map((s) => ({ tbl: s.tbl, remoteId: s.remoteId })),
      ...(summary.applied?.deferred ?? []).map((d) => ({ tbl: d.tbl, remoteId: d.remoteId }))];
    await store.put(ackName(peer), JSON.stringify({ throughSeq: packet.throughSeq, instance: packet.instance ?? null, at: new Date().toISOString(), held } satisfies AckBody));
  }

  // 3. leave our own packet for it
  const mine = await buildPacket(db, device, { maxBytes: opts.maxBytes, peer });
  if (mine) {
    await store.put(packetName(device), JSON.stringify(mine));
    summary.packet = mine;
    summary.sent = Object.values(mine.rows).reduce((s, r) => s + (r?.length ?? 0), 0);
    summary.deletes = mine.deletes.length;
  }
  return summary;
}

/** A packet store that keeps everything in memory: the shape the phone fills with Google Drive. */
export function memoryStore(initial: Record<string, string> = {}): PacketStore & { files: Record<string, string> } {
  const files: Record<string, string> = { ...initial };
  return {
    files,
    async put(name, body) { files[name] = body; },
    async get(name) { return files[name] ?? null; },
  };
}
