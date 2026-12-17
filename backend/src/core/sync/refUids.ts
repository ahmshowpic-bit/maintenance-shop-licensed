/**
 * The uid behind every reference a row carries.
 *
 * Ids are local to each device. A money row's `ref_id` points at a repair by THIS device's number, and the other device has
 * to translate it with a map built from what it has received. When the row it points at never travelled — the other device
 * already had it, or the packet was cut before reaching it — there is nothing to translate with, so the row was held as
 * «مفيش مرجع» (missing-reference) instead of landing in the totals. Fifteen money rows sat that way on his computer while
 * the phone showed them applied.
 *
 * A uid is random per row and the same on both devices, so every reference now travels with the uid of the row it points
 * at. The other side resolves the reference from that uid even when the parent row is not in the packet. The id stays
 * exactly as it was, and a build that does not read `__refs` behaves as before.
 */
import type { ADb } from '../database/adb';
import { foreignKeys, POLYMORPHIC, type Row } from './canonical';

export async function attachRefUids(db: ADb, tbl: string, row: Row): Promise<Row> {
  const refs: Record<string, string> = {};
  const uidOf = async (target: string, id: number): Promise<string | null> =>
    (await db.get<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? AND local_id = ?', target, id))?.uid ?? null;
  for (const fk of await foreignKeys(db, tbl)) {
    const value = row[fk.column];
    if (typeof value !== 'number') continue;
    const uid = await uidOf(fk.target, value);
    if (uid) refs[fk.column] = uid;
  }
  const poly = POLYMORPHIC[tbl];
  if (poly && typeof row.ref_id === 'number') {
    const target = poly.tables[String(row[poly.typeColumn] ?? '')];
    const uid = target ? await uidOf(target, row.ref_id) : null;
    if (uid) refs.ref_id = uid;
  }
  if (Object.keys(refs).length) (row as Row & { __refs?: Record<string, string> }).__refs = refs;
  return row;
}
