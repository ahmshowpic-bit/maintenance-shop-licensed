import { randomBytes } from 'node:crypto';
import type { ADb } from '../database/adb';
import { txFor } from '../database/adb';
import type { FirestoreClient, FsDoc } from './firestoreClient';
import { localBootstrap, type DeviceRole } from './protocol';

export const COMPARE_TABLES = ['capital_transactions', 'profit_transactions', 'repair_payments', 'stock_movements'] as const;
export type CompareTable = typeof COMPARE_TABLES[number];
export interface CompareTuple { rowUid: string; tuple: Record<string, string | number | null>; displayName?: string }
export type CompareLists = Record<CompareTable, CompareTuple[]>;
const MAX_RESPONSE_BYTES = 400_000;
const SESSION_RE = /^[a-f0-9]{32}$/;
const TUPLE_KEYS: Record<CompareTable, string[]> = {
  capital_transactions: ['amount', 'kind', 'created_at'],
  profit_transactions: ['amount', 'kind', 'created_at'],
  repair_payments: ['repairUid', 'amount', 'paid_at', 'deleted_at'],
  stock_movements: ['itemUid', 'change_qty', 'reason', 'created_at'],
};

function byteLength(value: string): number { return new TextEncoder().encode(value).byteLength; }
function emptyLists(): CompareLists { return { capital_transactions: [], profit_transactions: [], repair_payments: [], stock_movements: [] }; }

/** Ledger identity snapshots contain row UID and identity tuple only. Display names are intentionally device-local. */
export async function localCompareLists(db: ADb): Promise<{ lists: CompareLists; excludedWithoutUid: number }> {
  const lists = emptyLists();
  const money = async (tbl: 'capital_transactions' | 'profit_transactions'): Promise<CompareTuple[]> =>
    (await db.all<{ rowUid: string | null; amount: number; kind: string; created_at: string }>(
      `SELECT u.uid AS rowUid, t.amount, t.kind, t.created_at FROM ${tbl} t
       LEFT JOIN sync_uid u ON u.tbl = ? AND u.local_id = t.id ORDER BY t.created_at, t.id`, tbl))
      .filter((r): r is typeof r & { rowUid: string } => !!r.rowUid)
      .map((r) => ({ rowUid: r.rowUid, tuple: { amount: Number(r.amount), kind: r.kind, created_at: r.created_at } }));
  lists.capital_transactions = await money('capital_transactions');
  lists.profit_transactions = await money('profit_transactions');
  lists.repair_payments = (await db.all<{ rowUid: string | null; repairUid: string | null; repairCode: string | null; amount: number; paid_at: string; deleted_at: string | null }>(
    `SELECT u.uid AS rowUid, ru.uid AS repairUid, r.device_code AS repairCode, p.amount, p.paid_at, p.deleted_at
       FROM repair_payments p
       LEFT JOIN sync_uid u ON u.tbl = 'repair_payments' AND u.local_id = p.id
       LEFT JOIN sync_uid ru ON ru.tbl = 'repairs' AND ru.local_id = p.repair_id
       LEFT JOIN repairs r ON r.id = p.repair_id
      ORDER BY ru.uid, p.paid_at, p.id`))
    .filter((r): r is typeof r & { rowUid: string } => !!r.rowUid)
    .map((r) => ({ rowUid: r.rowUid, tuple: { repairUid: r.repairUid, amount: Number(r.amount), paid_at: r.paid_at, deleted_at: r.deleted_at }, ...(r.repairCode ? { displayName: r.repairCode } : {}) }));
  lists.stock_movements = (await db.all<{ rowUid: string | null; itemUid: string | null; itemName: string | null; change_qty: number; reason: string; created_at: string }>(
    `SELECT u.uid AS rowUid, iu.uid AS itemUid, i.name AS itemName, m.change_qty, m.reason, m.created_at
       FROM stock_movements m
       LEFT JOIN sync_uid u ON u.tbl = 'stock_movements' AND u.local_id = m.id
       LEFT JOIN sync_uid iu ON iu.tbl = 'items' AND iu.local_id = m.item_id
       LEFT JOIN items i ON i.id = m.item_id
      ORDER BY iu.uid, m.created_at, m.id`))
    .filter((r): r is typeof r & { rowUid: string } => !!r.rowUid)
    .map((r) => ({ rowUid: r.rowUid, tuple: { itemUid: r.itemUid, change_qty: Number(r.change_qty), reason: r.reason, created_at: r.created_at }, ...(r.itemName ? { displayName: r.itemName } : {}) }));
  const excludedWithoutUid = Number((await db.get<{ n: number }>(
    `SELECT
       (SELECT COUNT(*) FROM capital_transactions t LEFT JOIN sync_uid u ON u.tbl = 'capital_transactions' AND u.local_id = t.id WHERE u.uid IS NULL) +
       (SELECT COUNT(*) FROM profit_transactions t LEFT JOIN sync_uid u ON u.tbl = 'profit_transactions' AND u.local_id = t.id WHERE u.uid IS NULL) +
       (SELECT COUNT(*) FROM repair_payments t LEFT JOIN sync_uid u ON u.tbl = 'repair_payments' AND u.local_id = t.id WHERE u.uid IS NULL) +
       (SELECT COUNT(*) FROM stock_movements t LEFT JOIN sync_uid u ON u.tbl = 'stock_movements' AND u.local_id = t.id WHERE u.uid IS NULL) AS n`))?.n ?? 0);
  return { lists, excludedWithoutUid };
}

function parseLists(doc: FsDoc | null): CompareLists | null {
  if (!doc) return null;
  try {
    const lists = emptyLists();
    for (const tbl of COMPARE_TABLES) {
      const raw = doc.fields[tbl];
      if (typeof raw !== 'string') return null;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return null;
      const keys = TUPLE_KEYS[tbl];
      const rows: CompareTuple[] = [];
      for (const rawRow of parsed) {
        if (!rawRow || typeof rawRow !== 'object') return null;
        const candidate = rawRow as CompareTuple;
        if (typeof candidate.rowUid !== 'string' || !candidate.rowUid || !candidate.tuple || typeof candidate.tuple !== 'object') return null;
        const tuple = candidate.tuple as Record<string, unknown>;
        if (Object.keys(tuple).length !== keys.length || keys.some((key) => !(key in tuple))) return null;
        if (keys.some((key) => tuple[key] !== null && typeof tuple[key] !== 'string' && typeof tuple[key] !== 'number')) return null;
        rows.push({ rowUid: candidate.rowUid, tuple: Object.fromEntries(keys.map((key) => [key, tuple[key] as string | number | null])) });
      }
      if (new Set(rows.map((row) => row.rowUid)).size !== rows.length) return null;
      lists[tbl] = rows;
    }
    return lists;
  } catch { return null; }
}
function responseFields(lists: CompareLists, excludedWithoutUid: number, generation: number, device: DeviceRole, uid: string, instance: string): Record<string, string | number | boolean | null> {
  const fields: Record<string, string | number | boolean | null> = {
    protocol: 1, generation, device, deviceUid: uid, instance, excludedWithoutUid, at: new Date().toISOString(),
  };
  for (const tbl of COMPARE_TABLES) fields[tbl] = JSON.stringify(lists[tbl].map(({ rowUid, tuple }) => ({ rowUid, tuple })));
  const bytes = byteLength(JSON.stringify(fields));
  if (bytes > MAX_RESPONSE_BYTES) throw new Error(`قائمة المقارنة كبيرة جدًا (${bytes} بايت). لم تُرسل أي بيانات.`);
  return fields;
}
/** Where the shop's current comparison session lives. Both devices read it, so neither has to be told an id. */
const POINTER_PATH = 'ledgerCompareCurrent/state';
/** A session older than this is yesterday's: opening the screen starts a fresh one instead of joining it. */
const POINTER_FRESH_MS = 30 * 60_000;

function sessionPath(id: string): string { if (!SESSION_RE.test(id)) throw new Error('معرّف جلسة المقارنة غير صالح.'); return `ledgerCompare/${id}`; }
function responsePath(id: string, device: DeviceRole): string { return `${sessionPath(id)}/responses/${device}`; }

async function identity(db: ADb, client: FirestoreClient, role: DeviceRole): Promise<{ generation: number; uid: string; instance: string; peerUid: string; peerInstance: string }> {
  const local = await localBootstrap(db);
  if (local.state !== 'verified' || !local.device_uid || !local.peer_uid || !local.peer_instance || !local.shop_id)
    throw new Error('المقارنة تحتاج جهازين مربوطين ومكتملين.');
  const control = await client.getDoc('control/state');
  if (!control || Number(control.fields.generation) !== local.generation)
    throw new Error('جيل المزامنة تغيّر. أعد فتح المقارنة من جديد.');
  const ownUid = String(control.fields[role === 'pc' ? 'pcUid' : 'phoneUid'] ?? '');
  const peerUid = String(control.fields[role === 'pc' ? 'phoneUid' : 'pcUid'] ?? '');
  const instance = String(control.fields[role === 'pc' ? 'pcInstance' : 'phoneInstance'] ?? '');
  const peerInstance = String(control.fields[role === 'pc' ? 'phoneInstance' : 'pcInstance'] ?? '');
  if (!ownUid || ownUid !== local.device_uid || ownUid !== client.uid() || !peerUid || peerUid !== local.peer_uid
      || !instance || !peerInstance || peerInstance !== local.peer_instance)
    throw new Error('هوية أحد الجهازين تغيّرت. أعد فتح المقارنة بعد اكتمال المزامنة.');
  return { generation: local.generation, uid: ownUid, instance, peerUid, peerInstance };
}

export interface CompareSessionView {
  sessionId: string;
  generation: number;
  device: DeviceRole;
  own: CompareLists;
  peer: CompareLists | null;
  peerReady: boolean;
  excludedWithoutUid: number;
  peerExcludedWithoutUid?: number;
}

export async function createCompareSession(db: ADb, client: FirestoreClient, role: DeviceRole): Promise<CompareSessionView> {
  const who = await identity(db, client, role);
  const sessionId = randomBytes(16).toString('hex');
  const snapshot = await localCompareLists(db);
  const fields = responseFields(snapshot.lists, snapshot.excludedWithoutUid, who.generation, role, who.uid, who.instance);
  const manifest = {
    protocol: 1, generation: who.generation, createdByDevice: role, createdByUid: who.uid,
    createdByInstance: who.instance, peerDevice: role === 'pc' ? 'android' : 'pc', peerUid: who.peerUid,
    peerInstance: who.peerInstance, at: new Date().toISOString(),
  };
  await client.patchDoc(sessionPath(sessionId), manifest);
  await client.patchDoc(responsePath(sessionId, role), fields);
  return { sessionId, generation: who.generation, device: role, own: snapshot.lists, peer: null, peerReady: false, excludedWithoutUid: snapshot.excludedWithoutUid };
}

/**
 * Open the shop's comparison session: the same one on both devices, without copying an id.
 *
 * Whoever gets here first creates a session and writes the pointer; the other reads the pointer and publishes its list
 * into that same session. A pointer that is missing, from another generation, or older than half an hour is stale, so a
 * fresh session is opened and the pointer replaced. Two devices opening at the same instant both create, but the pointer
 * is the winner: the loser re-reads it and joins the winner's session instead of waiting in its own.
 */
export async function openCompareSession(db: ADb, client: FirestoreClient, role: DeviceRole): Promise<CompareSessionView> {
  const who = await identity(db, client, role);
  const pointer = await client.getDoc(POINTER_PATH).catch(() => null);
  const shared = pointer ? String(pointer.fields.sessionId ?? '') : '';
  const sharedGeneration = pointer ? Number(pointer.fields.generation) : Number.NaN;
  const sharedAt = pointer ? Date.parse(String(pointer.fields.at ?? '')) : Number.NaN;
  const fresh = SESSION_RE.test(shared) && sharedGeneration === who.generation
    && Number.isFinite(sharedAt) && Date.now() - sharedAt <= POINTER_FRESH_MS;
  if (fresh) {
    try { return await publishCompareResponse(db, client, role, shared); }
    catch { /* the pointer names a session this device cannot use: open a new one below */ }
  }
  // The session is opened on the computer; the phone only ever joins the one it finds there.
  if (role === 'android') throw new Error('المقارنة بتتفتح من الكمبيوتر الأول. اضغط «افتح المقارنة» هناك وبعدين هنا.');
  const opened = await createCompareSession(db, client, role);
  await client.patchDoc(POINTER_PATH, {
    sessionId: opened.sessionId, generation: who.generation, at: new Date().toISOString(),
    createdByDevice: role, createdByUid: who.uid, createdByInstance: who.instance,
  });
  const after = await client.getDoc(POINTER_PATH).catch(() => null);
  const winner = after ? String(after.fields.sessionId ?? '') : '';
  if (SESSION_RE.test(winner) && winner !== opened.sessionId && Number(after?.fields.generation) === who.generation) {
    return await publishCompareResponse(db, client, role, winner);
  }
  return opened;
}

export async function publishCompareResponse(db: ADb, client: FirestoreClient, role: DeviceRole, sessionId: string): Promise<CompareSessionView> {
  const who = await identity(db, client, role);
  const manifest = await client.getDoc(sessionPath(sessionId));
  if (!manifest || Number(manifest.fields.protocol) !== 1 || Number(manifest.fields.generation) !== who.generation
      || !(
        (String(manifest.fields.createdByDevice) === role && String(manifest.fields.createdByUid) === who.uid
          && String(manifest.fields.createdByInstance) === who.instance)
        || (String(manifest.fields.peerDevice) === role && String(manifest.fields.peerUid) === who.uid
          && String(manifest.fields.peerInstance) === who.instance)
      ))
    throw new Error('جلسة المقارنة لا تخص جيل المزامنة الحالي أو هوية هذا الجهاز.');
  const snapshot = await localCompareLists(db);
  const fields = responseFields(snapshot.lists, snapshot.excludedWithoutUid, who.generation, role, who.uid, who.instance);
  await client.patchDoc(responsePath(sessionId, role), fields);
  return readCompareSession(db, client, role, sessionId);
}

export async function readCompareSession(db: ADb, client: FirestoreClient, role: DeviceRole, sessionId: string): Promise<CompareSessionView> {
  const who = await identity(db, client, role);
  const manifest = await client.getDoc(sessionPath(sessionId));
  if (!manifest || Number(manifest.fields.protocol) !== 1 || Number(manifest.fields.generation) !== who.generation)
    throw new Error('جلسة المقارنة غير موجودة أو من جيل مزامنة قديم.');
  const isCreator = String(manifest.fields.createdByDevice) === role && String(manifest.fields.createdByUid) === who.uid
    && String(manifest.fields.createdByInstance) === who.instance;
  const isPeer = String(manifest.fields.peerDevice) === role && String(manifest.fields.peerUid) === who.uid
    && String(manifest.fields.peerInstance) === who.instance;
  if (!isCreator && !isPeer) throw new Error('جلسة المقارنة لا تخص هوية هذا الجهاز.');
  const peerRole: DeviceRole = role === 'pc' ? 'android' : 'pc';
  const peerDoc = await client.getDoc(responsePath(sessionId, peerRole));
  const own = await localCompareLists(db);
  const peerReady = Number(peerDoc?.fields.generation) === who.generation
    && String(peerDoc?.fields.deviceUid ?? '') === who.peerUid
    && String(peerDoc?.fields.instance ?? '') === who.peerInstance
    && !!parseLists(peerDoc);
  return { sessionId, generation: who.generation, device: role, own: own.lists, peer: peerReady ? parseLists(peerDoc) : null, peerReady,
    excludedWithoutUid: own.excludedWithoutUid, peerExcludedWithoutUid: peerReady ? Number(peerDoc?.fields.excludedWithoutUid ?? 0) : undefined };
}

export async function reJournalOwnedRows(db: ADb, requested: Array<{ tbl: string; rowUid: string }>): Promise<number> {
  if (!Array.isArray(requested) || requested.length > 500) throw new Error('عدد الصفوف المختارة غير صالح.');
  const unique = new Map<string, { tbl: CompareTable; rowUid: string }>();
  for (const item of requested) {
    if (!item || !COMPARE_TABLES.includes(item.tbl as CompareTable) || typeof item.rowUid !== 'string' || !item.rowUid)
      throw new Error('تتضمن القائمة صفًا لا يمكن مطابقته بمعرّفه.');
    unique.set(`${item.tbl}:${item.rowUid}`, { tbl: item.tbl as CompareTable, rowUid: item.rowUid });
  }
  let count = 0;
  await txFor(db).run(async () => {
    for (const { tbl, rowUid } of unique.values()) {
      const local = await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', tbl, rowUid);
      if (!local || !await db.get<{ id: number }>(`SELECT id FROM "${tbl}" WHERE id = ?`, local.local_id))
        throw new Error('أحد الصفوف المحددة غير موجود على هذا الجهاز؛ لم يُسجّل أي صف.');
    }
    for (const { tbl, rowUid } of unique.values()) {
      const local = await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', tbl, rowUid);
      if (!local) throw new Error('تعذّر مطابقة صف بمعرّفه.');
      await db.run("INSERT INTO change_log (tbl, row_id, op, actor) VALUES (?, ?, 'update', 'sync-compare')", tbl, local.local_id);
      count++;
    }
  });
  return count;
}

export function compareSessionResponseFieldsForTest(lists: CompareLists, generation: number, device: DeviceRole, uid: string, instance: string) {
  return responseFields(lists, 0, generation, device, uid, instance);
}
