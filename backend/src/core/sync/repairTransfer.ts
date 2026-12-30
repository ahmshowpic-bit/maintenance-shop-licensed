/**
 * The pull: asking the peer for rows this device is missing.
 *
 * The reconcile pass could always re-send its own rows and only COUNT the rows the peer held and it lacked — `incoming`
 * in the pass record. A row that existed only on the peer therefore stayed missing for ever, and the figures stayed
 * apart with every queue empty. This module is the missing direction, and it adds no second transfer: a request names
 * the rows, and the answer travels through the bootstrap chunk pipeline that is already proven (per-chunk digest,
 * manifest, idempotent apply by uid through applyMergeBundle).
 *
 * Three rules, because this writes to both devices:
 *  - A request names rows, never a whole table, and is capped: a device cannot be asked for unbounded work.
 *  - A request is validated on arrival: an unknown table, a bad uid, or an oversized list is refused, not trusted.
 *  - Applying the same answer twice leaves the same state: the rows go through the merge, which is idempotent by uid.
 */
import type { MergeTable } from './canonical';

/** The tables a repair may name. Exactly the tables the reconcile pass compares. */
export const REPAIR_TABLES = ['capital_transactions', 'profit_transactions', 'repair_payments', 'stock_movements',
  'items', 'supplier_purchases', 'repairs'] as const;
export type RepairTable = typeof REPAIR_TABLES[number];

/** One request is one table and one bucket's worth of rows. */
export const REPAIR_MAX_UIDS = 256;

const isRepairTable = (tbl: string): tbl is RepairTable => (REPAIR_TABLES as readonly string[]).includes(tbl);

/** A uid is the row's own identity; anything that is not a plain token is refused rather than escaped. */
const UID = /^[A-Za-z0-9_-]{1,64}$/;

export interface RepairRequest { tbl: RepairTable; bucket: number; uids: string[]; generation: number }

/** Where a request is written. One document per table and bucket, so two devices cannot overwrite each other's asks. */
export const repairRequestPath = (requester: 'pc' | 'phone', tbl: RepairTable, bucket: number): string =>
  `repairRequests/${requester}/${tbl}-${bucket}`;

/** The answer's generation: a repair transfer is its own generation, so it can never be mistaken for the whole shop. */
export const repairGeneration = (seq: number): string => `repair-${seq}`;
export const isRepairGeneration = (generation: string): boolean => /^repair-\d+$/.test(generation);

/** Built only from what the pass already knows; throws rather than writing something the peer would have to guess at. */
export function buildRepairRequest(a: { tbl: string; bucket: number; uids: string[]; generation: number }): RepairRequest {
  if (!isRepairTable(a.tbl)) throw new Error(`repair: unknown table ${a.tbl}`);
  if (!Number.isInteger(a.bucket) || a.bucket < 0) throw new Error('repair: bad bucket');
  if (!Number.isInteger(a.generation) || a.generation <= 0) throw new Error('repair: bad generation');
  const uids = [...new Set(a.uids)];
  if (!uids.length) throw new Error('repair: nothing to ask for');
  if (uids.length > REPAIR_MAX_UIDS) throw new Error(`repair: ${uids.length} uids is over the ${REPAIR_MAX_UIDS} limit`);
  for (const uid of uids) if (!UID.test(uid)) throw new Error(`repair: bad uid ${uid}`);
  return { tbl: a.tbl, bucket: a.bucket, uids, generation: a.generation };
}

/** Read back off the wire. A malformed or hostile document is refused whole, never partly honoured. */
export function parseRepairRequest(fields: Record<string, unknown> | undefined | null): RepairRequest | null {
  if (!fields) return null;
  const tbl = String(fields.tbl ?? '');
  if (!isRepairTable(tbl)) return null;
  const bucket = Number(fields.bucket ?? -1);
  const generation = Number(fields.generation ?? 0);
  let uids: unknown = fields.uids;
  if (typeof uids === 'string') { try { uids = JSON.parse(uids); } catch { return null; } }
  if (!Array.isArray(uids) || !uids.length || uids.length > REPAIR_MAX_UIDS) return null;
  if (!Number.isInteger(bucket) || bucket < 0 || !Number.isInteger(generation) || generation <= 0) return null;
  const out: string[] = [];
  for (const u of uids) { const s = String(u); if (!UID.test(s)) return null; out.push(s); }
  return { tbl, bucket, uids: [...new Set(out)], generation };
}

/**
 * What to ask the peer for: the uids it holds and this device does not.
 *
 * The pass used to count these and stop there — «the journal will carry them» — which is true only while the journal is
 * still holding them. Once the queue is empty, a row that never arrived can never be asked for, and the figures stay
 * apart with nothing left to send. This is the list the request is built from.
 */
export function missingFromMine(peerUids: readonly unknown[], mineUids: readonly string[]): string[] {
  const mine = new Set(mineUids);
  const out: string[] = [];
  for (const raw of peerUids) {
    const uid = String(raw);
    if (mine.has(uid) || !UID.test(uid)) continue;
    if (!out.includes(uid)) out.push(uid);
    if (out.length >= REPAIR_MAX_UIDS) break;
  }
  return out;
}

/**
 * Writes one request per bucket. Returns how many rows were asked for.
 *
 * The peer reads these on its own exchange tick; a device that is offline leaves them sitting for when it returns, which
 * is the whole point — the ask must not depend on both devices being awake at the same moment. An ask that does not
 * validate is dropped, never written half-formed: a peer must never be handed something it has to guess at.
 */
export async function writeRepairRequests(
  client: { patchDoc(path: string, fields: Record<string, string | number | boolean | null>): Promise<unknown> },
  requester: 'pc' | 'phone',
  asks: ReadonlyArray<{ tbl: RepairTable; bucket: number; uids: string[] }>,
  generation: number,
  at: string,
): Promise<number> {
  let requested = 0;
  for (const ask of asks) {
    try {
      const req = buildRepairRequest({ tbl: ask.tbl, bucket: ask.bucket, uids: ask.uids, generation });
      await client.patchDoc(repairRequestPath(requester, req.tbl, req.bucket), {
        tbl: req.tbl, bucket: req.bucket, generation: req.generation,
        uids: JSON.stringify(req.uids), at,
      });
      requested += req.uids.length;
    } catch { /* an invalid ask is not written */ }
  }
  return requested;
}

/** The rows the answer must carry: this device's own rows for the requested uids, and nothing else. */
export const rowsForRepair = <T extends { uid: string }>(rows: readonly T[], uids: readonly string[]): T[] => {
  const want = new Set(uids);
  return rows.filter((r) => want.has(r.uid));
};

/** The pass record fields this adds, so a repair is auditable rather than a number that quietly moved. */
export interface RepairOutcome { requested: number; received: number; applied: number; refused: number; stillMissing: string[] }

export const repairOutcome = (a: RepairOutcome): RepairOutcome => ({
  requested: a.requested, received: a.received, applied: a.applied, refused: a.refused,
  stillMissing: [...new Set(a.stillMissing)].slice(0, REPAIR_MAX_UIDS),
});

/** The card's sentence when a difference is only in a trigger-maintained column: named, not hidden. */
export const derivedOnlyText = (tables: readonly string[]): string =>
  tables.length
    ? `فرق محسوب تلقائيًا في: ${tables.join('، ')}. مش بيتنقل بين الجهازين، وبيتحسب من الحركات على كل جهاز.`
    : '';
