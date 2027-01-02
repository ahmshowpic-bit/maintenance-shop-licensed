/**
 * «المصالحة التلقائية»: both devices of a shop compare the ledger tables they both keep, by row identity, and each one
 * re-sends the rows the other is missing — without a session id, without a button, without asking anybody.
 *
 * The shared truth is a digest per device, not a conversation: each device publishes, for each covered table, 256 buckets
 * of (count, xor, sum) over the row uids that fall in them, plus the uid list of a bucket on demand. Equal buckets are
 * settled without reading a row; only a bucket that differs is opened and compared exactly. That keeps the traffic bounded
 * on a shop with tens of thousands of rows.
 *
 * A device re-sends the rows it owns and ASKS for the rows the peer owns and it lacks. It used to only count the second
 * kind and wait for the journal to carry them — true while the journal still held them, false once the queue is empty,
 * and that is exactly how a row that never arrived stayed missing for ever with every figure apart. The ask is a request
 * document (repairTransfer.ts); the answer travels through the bootstrap chunk pipeline, and applying it twice merges
 * into the same row.
 */
import type { ADb } from '../database/adb';
import type { FirestoreClient } from './firestoreClient';
import type { DeviceRole } from './protocol';
import { reJournalOwnedRows } from './compareResend';
import { missingFromMine, writeRepairRequests, type RepairTable } from './repairTransfer';
import { answerInbox, applyAnswer } from './repairExchange';
import { ensureInstance } from './instance';
import { ownPendingCount, PEER_OWING_KEYS } from './compare';
import { isQuotaRefusal, noteQuotaRefusal } from './quotaGuard';

export const RECONCILE_TABLES = ['capital_transactions', 'profit_transactions', 'repair_payments', 'stock_movements',
  'items', 'supplier_purchases', 'repairs'] as const;
export type ReconcileTable = typeof RECONCILE_TABLES[number];

/**
 * Tables whose VALUES can drift, not only their rows. The digest hashes these columns with the uid, so an item quantity,
 * a purchase's paid amount or a repair status that disagrees opens its bucket exactly the way a missing row does — and the
 * repair is the rows that PRODUCE that number (a movement, an allocation, a return), never the cached sum itself.
 */
export const VALUE_COLUMNS: Partial<Record<ReconcileTable, readonly string[]>> = {
  // EVERY covered table, not just the three that started with it. A digest built from row identity alone says two devices
  // agree whenever they hold the same rows with the same uids - so an amount edited in place, or a payment re-pointed at
  // another repair, was invisible: the counts matched, the pass said «ran» with nothing to do, and the money stayed apart.
  // The row count was never the truth; the content is.
  capital_transactions: ['amount', 'kind', 'note', 'ref_type', 'ref_id', 'created_at'],
  profit_transactions: ['amount', 'kind', 'note', 'ref_type', 'ref_id', 'created_at'],
  repair_payments: ['repair_id', 'amount', 'paid_at', 'note'],
  stock_movements: ['item_id', 'change_qty', 'reason', 'price_at_time', 'ref_type', 'ref_id'],
  items: ['quantity', 'purchase_price'],
  supplier_purchases: ['paid_amount', 'returned_qty'],
  repairs: ['status', 'delivered_at'],
};

export const BUCKET_COUNT = 256;
/** Bounds: a pass may repair this many rows and open this many buckets, and runs at most this often. */
export const PASS_ROW_BUDGET = 200;
export const PASS_BUCKET_BUDGET = 16;
export const PASS_INTERVAL_MS = 15 * 60_000;
/** A row is re-sent at most once per window, and given up on after this many attempts until the peer digest changes. */
export const ROW_THROTTLE_MS = 15 * 60_000;
export const ROW_MAX_TRIES = 3;
/**
 * The peer's digest must be this fresh: an old one describes a device that may not be there.
 *
 * It has to be strictly LONGER than the pass interval, because a peer publishes its digest on its own pass. With the
 * interval at fifteen minutes and this at ten, every pass found a digest older than the bound and skipped as
 * «peer-digest-stale» — the pass could never run at all. The window is the interval plus five minutes of slack.
 */
export const PEER_DIGEST_FRESH_MS = PASS_INTERVAL_MS + 5 * 60_000;

const digestPath = (role: DeviceRole): string => `ledgerDigest/${role}`;
const bucketPath = (role: DeviceRole, tbl: ReconcileTable, bucket: number): string => `ledgerDigest/${role}/buckets/${tbl}-${bucket}`;
const THROTTLE_KEY = 'sync_auto_reconcile_rows';
const STATUS_KEY = 'sync_auto_reconcile_status';
const DIGEST_SIG_KEY = 'sync_auto_reconcile_digest_sig';
/** This device's last published section hashes, so the pass can name the sections that differ without rescanning. */
const HASHES_KEY = 'sync_auto_reconcile_section_hashes';
/** One-time marker: the dead-end movement reports the older builds left are cleared once. */
const STOCK_REPORTS_CLEARED_KEY = 'sync_stock_reports_cleared_v2';

export interface Bucket { n: number; xor: number; sum: number }
export interface TableDigest { count: number; buckets: Bucket[] }
export type Digests = Record<ReconcileTable, TableDigest>;
export interface UnresolvedRow { tbl: ReconcileTable; count: number }
/** One record per run, written whether the pass worked or stopped at a gate, so a diagnostics export names the reason. */
export interface PassStatus {
  at: string;
  gate: 'ran' | 'throttled' | 'peer-offline' | 'queue-busy' | 'peer-digest-stale' | 'error';
  ownGeneration: number;
  peerGeneration: number | null;
  peerDigestAgeMs: number | null;
  ownPending: number | null;
  peerPending: number | null;
  differingBuckets: number | null;
  /** Sections whose whole-content hash differs: the readable answer to «where do the two devices disagree». */
  differingSections?: string[] | null;
  bucketsOpened: number | null;
  repairs: number | null;
  incoming: number | null;
  /** rows this pass asked the peer for, because the peer holds them and this device does not */
  requested: number | null;
  /** why the attempt threw, when it threw: a pass that failed must still leave a record behind */
  error?: string;
  /** rows this pass answered for the peer, and rows it applied from the peer's answer */
  answered?: number | null;
  applied?: number | null;
  /** How many rows differ per table, as this pass counted them: `here` = this device holds it and the peer does not,
   *  `there` = the peer holds it and this device does not. Capped by the pass budgets, so a large shop reads "at least". */
  differingByTable?: Array<{ tbl: string; here: number; there: number }> | null;
  /** A bounded sample of those rows with a readable name, so an export names the row instead of a UID. */
  differingRows?: Array<{ tbl: string; uid: string; name: string | null; side: 'here' | 'there' }> | null;
  /** One sentence a person can read. A clean pass says «مفيش صفوف مختلفة» — it does not stay silent. */
  summary?: string | null;
}
export const PASS_STATUS_KEY = 'sync_auto_reconcile_pass';

/** How many differing rows a pass names per direction: enough to recognise the gap, never a dump. */
export const DIFFERING_SAMPLE_PER_SIDE = 10;

/** The rows behind the counts: capped per side, both directions kept, so a diagnostics line can name them. */
export function differingRowSample(
  repairs: Array<{ tbl: string; rowUid: string }>,
  asks: Array<{ tbl: string; uids: string[] }>,
  perSide = DIFFERING_SAMPLE_PER_SIDE,
): Array<{ tbl: string; uid: string; side: 'here' | 'there' }> {
  const here = repairs.slice(0, perSide).map((r) => ({ tbl: r.tbl, uid: r.rowUid, side: 'here' as const }));
  const there: Array<{ tbl: string; uid: string; side: 'there' }> = [];
  for (const ask of asks) {
    for (const uid of ask.uids) {
      if (there.length >= perSide) break;
      there.push({ tbl: ask.tbl, uid, side: 'there' as const });
    }
  }
  return [...here, ...there];
}

/** Per-table counts in both directions, biggest gap first. */
export function differingByTableCounts(
  repairs: Array<{ tbl: string; rowUid: string }>,
  asks: Array<{ tbl: string; uids: string[] }>,
): Array<{ tbl: string; here: number; there: number }> {
  const out = new Map<string, { tbl: string; here: number; there: number }>();
  const get = (tbl: string): { tbl: string; here: number; there: number } => {
    const found = out.get(tbl) ?? { tbl, here: 0, there: 0 };
    out.set(tbl, found);
    return found;
  };
  for (const r of repairs) get(r.tbl).here += 1;
  for (const a of asks) get(a.tbl).there += a.uids.length;
  return [...out.values()].filter((r) => r.here || r.there).sort((a, b) => (b.here + b.there) - (a.here + a.there));
}

/** The sentence the export prints. A clean pass says so out loud: silence is what has cost this shop all evening. */
export function differingRowsSummary(
  rows: Array<{ tbl: string; uid: string; name: string | null; side: 'here' | 'there' }>,
  counts: Array<{ tbl: string; here: number; there: number }>,
): string {
  if (!counts.length) return 'مفيش صفوف مختلفة بين الجهازين.';
  const total = counts.reduce((n, c) => n + c.here + c.there, 0);
  const tables = counts.map((c) => `${c.tbl} هنا ${c.here} / عند الكمبيوتر ${c.there}`).join('، ');
  const named = rows.slice(0, 20).map((r) => `${r.side === 'here' ? 'هنا' : 'عند الكمبيوتر'}: ${r.name ?? `${r.tbl} ${r.uid.slice(0, 8)}`}`).join('، ');
  return `${total} صف مختلف على الأقل — ${tables}${named ? ` | ${named}` : ''}`;
}

/** The name a person would recognise for a row, where the table has one. A uid is the fact; the name is the courtesy. */
async function rowName(db: ADb, tbl: string, uid: string): Promise<string | null> {
  try {
    if (tbl === 'repairs') {
      const r = await db.get<{ code: string | null }>(
        "SELECT r.device_code AS code FROM repairs r JOIN sync_uid u ON u.tbl = 'repairs' AND u.local_id = r.id WHERE u.uid = ?", uid);
      return r?.code ?? null;
    }
    if (tbl === 'items') {
      const r = await db.get<{ name: string | null }>(
        "SELECT i.name AS name FROM items i JOIN sync_uid u ON u.tbl = 'items' AND u.local_id = i.id WHERE u.uid = ?", uid);
      return r?.name ?? null;
    }
    if (tbl === 'capital_transactions' || tbl === 'profit_transactions') {
      const r = await db.get<{ amount: number; created_at: string }>(
        `SELECT t.amount AS amount, t.created_at AS created_at FROM ${tbl} t JOIN sync_uid u ON u.tbl = ? AND u.local_id = t.id WHERE u.uid = ?`, tbl, uid);
      return r ? `${r.amount} @ ${String(r.created_at).slice(0, 10)}` : null;
    }
    if (tbl === 'repair_payments') {
      const r = await db.get<{ amount: number; paid_at: string }>(
        "SELECT p.amount AS amount, p.paid_at AS paid_at FROM repair_payments p JOIN sync_uid u ON u.tbl = 'repair_payments' AND u.local_id = p.id WHERE u.uid = ?", uid);
      return r ? `${r.amount} @ ${String(r.paid_at).slice(0, 10)}` : null;
    }
    if (tbl === 'stock_movements') {
      const r = await db.get<{ change_qty: number; created_at: string }>(
        "SELECT m.change_qty AS change_qty, m.created_at AS created_at FROM stock_movements m JOIN sync_uid u ON u.tbl = 'stock_movements' AND u.local_id = m.id WHERE u.uid = ?", uid);
      return r ? `${r.change_qty} @ ${String(r.created_at).slice(0, 10)}` : null;
    }
  } catch { /* a name is a courtesy; the uid is the fact */ }
  return null;
}

export interface ReconcileResult {
  /** rows re-sent by this pass */
  repaired: number;
  /** rows the peer has and this device does not: nothing to do, the journal will carry them */
  incoming: number;
  /** rows this device still holds that the peer lacks after the attempt budget */
  unresolved: UnresolvedRow[];
  /** why the pass did nothing, when it did nothing */
  skipped?: 'peer-offline' | 'queue-busy' | 'peer-digest-stale' | 'throttled' | 'error';
}

const hash32 = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
};
const bucketOf = (uid: string): number => parseInt(uid.slice(0, 2), 16) || 0;

/** Every uid this device holds for the covered tables, grouped by bucket, from one scan per table. */
async function uidsByBucket(db: ADb): Promise<Record<ReconcileTable, string[][]>> {
  const out = {} as Record<ReconcileTable, string[][]>;
  for (const tbl of RECONCILE_TABLES) {
    const buckets: string[][] = Array.from({ length: BUCKET_COUNT }, () => []);
    const rows = await db.all<{ uid: string }>('SELECT uid FROM sync_uid WHERE tbl = ? ORDER BY uid', tbl);
    for (const row of rows) if (typeof row.uid === 'string' && row.uid.length >= 2) buckets[bucketOf(row.uid)]?.push(row.uid);
    out[tbl] = buckets;
  }
  return out;
}

/** The compared value of one row, as the digest sees it. */
const valueFp = (cols: readonly string[], row: Record<string, unknown>): string => cols.map((c) => String(row[c] ?? '')).join('|');

/** Every compared value this device holds, by uid, for one table. */
async function valuesByUid(db: ADb, tbl: ReconcileTable): Promise<Map<string, string>> {
  const cols = VALUE_COLUMNS[tbl];
  const out = new Map<string, string>();
  if (!cols) return out;
  const rows = await db.all<Record<string, unknown>>(
    `SELECT s.uid AS __uid, ${cols.map((c) => `t."${c}" AS "${c}"`).join(', ')}
       FROM sync_uid s JOIN ${tbl} t ON t.id = s.local_id WHERE s.tbl = ?`, tbl);
  for (const r of rows) {
    const uid = String(r.__uid ?? '');
    if (uid.length >= 2) out.set(uid, valueFp(cols, r));
  }
  return out;
}

export function digestOf(buckets: string[][], values?: Map<string, string>): TableDigest {
  let count = 0;
  const out: Bucket[] = buckets.map((uids) => {
    let xor = 0, sum = 0;
    for (const uid of uids) {
      const fp = values?.get(uid);
      const h = hash32(fp === undefined ? uid : `${uid}:${fp}`);
      xor ^= h; sum = (sum + h) >>> 0;
    }
    count += uids.length;
    return { n: uids.length, xor, sum };
  });
  return { count, buckets: out };
}

export async function localDigests(db: ADb): Promise<Digests> {
  const grouped = await uidsByBucket(db);
  const out = {} as Digests;
  for (const tbl of RECONCILE_TABLES) out[tbl] = digestOf(grouped[tbl], await valuesByUid(db, tbl));
  return out;
}

/** Buckets whose count or fingerprint differs: the only ones worth opening. */
export function differingBuckets(own: TableDigest, peer: TableDigest): number[] {
  const out: number[] = [];
  for (let b = 0; b < BUCKET_COUNT; b++) {
    const a = own.buckets[b] ?? { n: 0, xor: 0, sum: 0 };
    const p = peer.buckets[b];
    if (!p || a.n !== p.n || a.xor !== p.xor || a.sum !== p.sum) out.push(b);
  }
  return out;
}

function parseDigests(doc: { fields: Record<string, string | number | boolean | null> } | null): Digests | null {
  if (!doc) return null;
  const out = {} as Digests;
  for (const tbl of RECONCILE_TABLES) {
    const raw = doc.fields[tbl];
    if (typeof raw !== 'string') return null;
    try {
      const parsed = JSON.parse(raw) as TableDigest;
      if (!parsed || !Array.isArray(parsed.buckets) || parsed.buckets.length !== BUCKET_COUNT) return null;
      out[tbl] = parsed;
    } catch { return null; }
  }
  return out;
}

const digestFields = (d: Digests, generation: number, instance: string, hashes?: Record<string, string>): Record<string, string | number | boolean | null> => {
  // `instance` is the device's own journal id: the rules accept a digest from the device the control record names, and
  // never on the strength of a generation or a transfer state. A report says who wrote it, nothing more.
  const fields: Record<string, string | number | boolean | null> = { protocol: 1, generation, instance, at: new Date().toISOString() };
  for (const tbl of RECONCILE_TABLES) fields[tbl] = JSON.stringify(d[tbl]);
  if (hashes) for (const tbl of RECONCILE_TABLES) fields[`hash_${tbl}`] = hashes[tbl] ?? '';
  return fields;
};

/**
 * One value per section (one per covered table), computed from the WHOLE content of that table: every uid and every
 * compared column, sorted, rolled into 32 bits and written as hex. Equal hashes mean the two devices genuinely hold the
 * same rows with the same values; a different hash names the exact section, which can then be opened bucket by bucket
 * until the differing row is found. Row counts cannot do this: two rows can change while the count stays the same.
 */
export function sectionHashes(grouped: Record<ReconcileTable, string[][]>, values: Partial<Record<ReconcileTable, Map<string, string>>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const tbl of RECONCILE_TABLES) {
    const rows: string[] = [];
    for (const uids of grouped[tbl]) for (const uid of uids) rows.push(`${uid}:${values[tbl]?.get(uid) ?? ''}`);
    rows.sort();
    let h = 2166136261;
    for (const row of rows) for (let i = 0; i < row.length; i++) { h ^= row.charCodeAt(i); h = Math.imul(h, 16777619); }
    out[tbl] = (h >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}

const signature = (d: Digests): string => {
  const parts: string[] = [];
  for (const tbl of RECONCILE_TABLES) parts.push(`${tbl}:${d[tbl].count}:${d[tbl].buckets.map((b) => `${b.n}.${b.xor}.${b.sum}`).join(',')}`);
  return parts.join('|');
};

const setting = async (db: ADb, key: string): Promise<string | null> => {
  try { return (await db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key))?.value ?? null; } catch { return null; }
};
const putSetting = async (db: ADb, key: string, value: string): Promise<void> => {
  await db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
};

interface ThrottleRow { at: number; tries: number }
type Throttle = Record<string, ThrottleRow>;

const readThrottle = async (db: ADb): Promise<Throttle> => {
  try { return JSON.parse((await setting(db, THROTTLE_KEY)) ?? '{}') as Throttle; } catch { return {}; }
};

const BUCKET_SIG_KEY = 'sync_auto_reconcile_bucket_sigs';

/**
 * Publish this device's digest and the uid list of every non-empty bucket.
 *
 * Both writes are skipped when nothing changed: the document carries a signature of all buckets, and each bucket document
 * carries its own fingerprint, so a quiet shop writes nothing at all and a busy one writes only the buckets that moved.
 */
export async function publishDigest(db: ADb, client: FirestoreClient, role: DeviceRole, generation: number): Promise<Digests> {
  const grouped = await uidsByBucket(db);
  const digests = {} as Digests;
  const values = {} as Partial<Record<ReconcileTable, Map<string, string>>>;
  for (const tbl of RECONCILE_TABLES) {
    if (VALUE_COLUMNS[tbl]) values[tbl] = await valuesByUid(db, tbl);
    digests[tbl] = digestOf(grouped[tbl], values[tbl]);
  }
  const sig = signature(digests);
  const hashes = sectionHashes(grouped, values);
  const instance = await ensureInstance(db);
  await putSetting(db, HASHES_KEY, JSON.stringify(hashes)).catch(() => undefined);
  const lastWrite = Number((await setting(db, `${DIGEST_SIG_KEY}_at`)) ?? 0);
  // A device that is open must keep its digest fresh even when nothing changed: the peer refuses a digest older than ten
  // minutes, and after a day apart that would be every digest — the healing would never start. One small write per five
  // minutes is the price of being found.
  const stale = !lastWrite || Date.now() - lastWrite > 5 * 60_000;
  if (stale) {
    await client.patchDoc(digestPath(role), digestFields(digests, generation, instance, hashes));
    await putSetting(db, `${DIGEST_SIG_KEY}_at`, String(Date.now()));
  }
  if ((await setting(db, DIGEST_SIG_KEY)) !== sig) {
    await client.patchDoc(digestPath(role), digestFields(digests, generation, instance, hashes));
    await putSetting(db, DIGEST_SIG_KEY, sig);
    let published: Record<string, string> = {};
    try { published = JSON.parse((await setting(db, BUCKET_SIG_KEY)) ?? '{}') as Record<string, string>; } catch { published = {}; }
    for (const tbl of RECONCILE_TABLES) {
      for (let b = 0; b < BUCKET_COUNT; b++) {
        const uids = grouped[tbl][b]!;
        const key = `${tbl}-${b}`;
        const bucket = digests[tbl].buckets[b]!;
        const fp = `${bucket.n}.${bucket.xor}.${bucket.sum}`;
        if (!uids.length || published[key] === fp) continue;
        const doc: Record<string, string | number> = { protocol: 1, generation, at: new Date().toISOString(), uids: JSON.stringify(uids) };
        const vals = values[tbl];
        if (vals) doc.vals = JSON.stringify(uids.map((uid) => [uid, vals.get(uid) ?? '']));
        await client.patchDoc(bucketPath(role, tbl, b), doc);
        published[key] = fp;
      }
    }
    await putSetting(db, BUCKET_SIG_KEY, JSON.stringify(published));
  }
  return digests;
}

/**
 * The rows that PRODUCE a compared value: a movement for an item's quantity, an allocation or a return for a purchase's
 * paid amount, the row itself when the compared columns are its own content. The cached sum is never pushed: the other
 * device recomputes it from these, which is the only way the two numbers agree for the right reason.
 */
async function producersOf(db: ADb, tbl: ReconcileTable, uid: string): Promise<Array<{ tbl: string; rowUid: string }>> {
  if (tbl === 'repairs') return [{ tbl: 'repairs', rowUid: uid }];
  if (tbl === 'items') {
    // The row carries what he typed (purchase price and the rest); the movements carry the quantity the peer recomputes.
    const movements = (await db.all<{ uid: string }>(
      `SELECT s.uid FROM sync_uid s JOIN stock_movements m ON m.id = s.local_id
        WHERE s.tbl = 'stock_movements' AND m.item_id = (SELECT local_id FROM sync_uid WHERE tbl = 'items' AND uid = ?)`, uid))
      .map((r) => ({ tbl: 'stock_movements', rowUid: r.uid }));
    return [{ tbl: 'items', rowUid: uid }, ...movements];
  }
  if (tbl === 'supplier_purchases') {
    const local = (await db.get<{ local_id: number }>('SELECT local_id FROM sync_uid WHERE tbl = ? AND uid = ?', tbl, uid))?.local_id;
    if (!local) return [];
    const out: Array<{ tbl: string; rowUid: string }> = [{ tbl: 'supplier_purchases', rowUid: uid }];
    for (const t of ['supplier_payment_allocations', 'supplier_returns'] as const) {
      const rows = await db.all<{ uid: string }>(
        `SELECT s.uid FROM sync_uid s JOIN ${t} x ON x.id = s.local_id WHERE s.tbl = ? AND x.purchase_id = ?`, t, local);
      out.push(...rows.map((r) => ({ tbl: t, rowUid: r.uid })));
    }
    return out;
  }
  return [];
}

/**
 * One reconciliation pass. It does nothing at all unless the peer is online, both queues are empty, the peer's digest is
 * fresh and the last pass is older than the interval — so it never competes with the ordinary exchange.
 */
export async function autoReconcile(
  db: ADb, client: FirestoreClient, role: DeviceRole, generation: number, nowMs = Date.now(),
): Promise<ReconcileResult> {
  try {
    return await autoReconcilePass(db, client, role, generation, nowMs);
  } catch (e) {
    // A pass that THREW used to leave yesterday's record in place, so the card and the diagnostics export could not say
    // whether the pass was running at all. Every attempt now leaves a record, including the ones that failed.
    const record: PassStatus = { at: new Date(nowMs).toISOString(), gate: 'error', ownGeneration: generation, peerGeneration: null,
      peerDigestAgeMs: null, ownPending: null, peerPending: null, differingBuckets: null, bucketsOpened: null,
      repairs: null, incoming: null, requested: null, error: String((e as Error)?.message ?? e).slice(0, 300) };
    await putSetting(db, PASS_STATUS_KEY, JSON.stringify(record)).catch(() => undefined);
    await putSetting(db, `${STATUS_KEY}_at`, String(nowMs)).catch(() => undefined);
    // Google said the allowance is spent: arm the quiet window here, where the error is in hand, so every caller of the
    // pass — the timer, a manual run — stops asking instead of turning a refusal into a storm.
    if (isQuotaRefusal(e)) await noteQuotaRefusal(db).catch(() => 0);
    throw e;
  }
}

async function autoReconcilePass(
  db: ADb, client: FirestoreClient, role: DeviceRole, generation: number, nowMs = Date.now(),
): Promise<ReconcileResult> {
  const peerRole: DeviceRole = role === 'pc' ? 'android' : 'pc';
  const writeStatus = async (st: Omit<PassStatus, 'at'>): Promise<void> => {
    const record: PassStatus = { at: new Date(nowMs).toISOString(), ...st };
    await putSetting(db, PASS_STATUS_KEY, JSON.stringify(record)).catch(() => undefined);
  };
  const stop = async (gate: PassStatus['gate'], extra: Partial<PassStatus> = {}): Promise<ReconcileResult> => {
    await writeStatus({ gate, ownGeneration: generation, peerGeneration: null, peerDigestAgeMs: null,
      ownPending: null, peerPending: null, differingBuckets: null, bucketsOpened: null, repairs: null, incoming: null, requested: null, ...extra });
    // An attempt that stopped counts as an attempt: without this the caller would try again on every tick, and each try
    // is a Firestore read of the peer's digest. One attempt per interval, whatever the outcome.
    await putSetting(db, `${STATUS_KEY}_at`, String(nowMs)).catch(() => undefined);
    return { repaired: 0, incoming: 0, unresolved: await unresolvedFromStore(db), skipped: gate === 'ran' ? undefined : gate };
  };

  // A movement the older builds filed as «تحديثات لم تُطبق» is not an answer he can give: it is a movement waiting for
  // the row that brought the item in. It comes again through the pass and is retried there, so the stale line goes once.
  if ((await setting(db, STOCK_REPORTS_CLEARED_KEY)) !== '1') {
    await db.run("DELETE FROM sync_report WHERE tbl = 'stock_movements' AND seen_at IS NULL");
    await putSetting(db, STOCK_REPORTS_CLEARED_KEY, '1');
  }

  // The digest is published FIRST, before every gate. It used to be published after the interval, presence and queue
  // checks, so a device that was throttled, busy or backgrounded never published one — and the other device sat at
  // «peer-digest-stale» for ever, however online the first one was. Being findable cannot depend on the other side.
  const own = await publishDigest(db, client, role, generation);

  const last = Number((await setting(db, `${STATUS_KEY}_at`)) ?? 0);
  if (last && nowMs - last < PASS_INTERVAL_MS) return await stop('throttled');

  // Liveness is the peer's own digest document, not the stored presence setting. Presence is written by the peer's
  // exchange tick, and that tick is skipped entirely while a device is idle (shouldTouchFirebase) — so on a quiet shop
  // the setting expired, this pass stopped at «peer-offline» for ever, and the very rows that needed healing never moved.
  // The digest's server-stamped updateTime says the same thing without depending on the other device being busy.
  const peerDoc = await client.getDoc(digestPath(peerRole)).catch(() => null);
  const peer = parseDigests(peerDoc);
  // Where do we disagree, in words a person can read: one hash per section, over the whole content of that section.
  const ownHashes = await (async (): Promise<Record<string, string>> => {
    try { return JSON.parse((await setting(db, HASHES_KEY)) ?? '{}') as Record<string, string>; } catch { return {}; }
  })();
  const peerHashes: Record<string, string> = {};
  for (const tbl of RECONCILE_TABLES) peerHashes[tbl] = String(peerDoc?.fields[`hash_${tbl}`] ?? '');
  const sectionsApart = RECONCILE_TABLES.filter((tbl) => (ownHashes[tbl] ?? '') !== (peerHashes[tbl] ?? ''));
  const peerGeneration = peerDoc && peerDoc.fields.generation !== undefined ? Number(peerDoc.fields.generation) : null;
  const serverStamp = peerDoc?.updateTime ? Date.parse(peerDoc.updateTime) : Number.NaN;
  const writtenStamp = peerDoc ? Date.parse(String(peerDoc.fields.at ?? '')) : Number.NaN;
  const peerStamp = Number.isFinite(serverStamp) ? serverStamp : writtenStamp;
  const peerDigestAgeMs = Number.isFinite(peerStamp) ? nowMs - peerStamp : null;
  if (!peer || peerGeneration !== generation || peerDigestAgeMs === null || peerDigestAgeMs > PEER_DIGEST_FRESH_MS) {
    return await stop('peer-digest-stale', { peerGeneration, peerDigestAgeMs, differingSections: sectionsApart });
  }

  const ownPending = await ownPendingCount(db);
  const peerPending = Number((await setting(db, PEER_OWING_KEYS.pending)) ?? 0);
  if (ownPending !== 0 || peerPending !== 0) return await stop('queue-busy', { ownPending, peerPending, peerGeneration, peerDigestAgeMs });

  // A peer whose data moved deserves a fresh set of attempts: rows given up on earlier are retried once it changes.
  const peerSig = signature(peer);
  if ((await setting(db, `${THROTTLE_KEY}_peer_sig`)) !== peerSig) {
    await putSetting(db, THROTTLE_KEY, '{}');
    await putSetting(db, `${THROTTLE_KEY}_peer_sig`, peerSig);
  }

  const ownBuckets = await uidsByBucket(db);
  const throttle = await readThrottle(db);
  const repairs: Array<{ tbl: string; rowUid: string }> = [];
  /** buckets where the peer holds rows this device does not: each becomes one request, never one request per row */
  const asks: Array<{ tbl: RepairTable; bucket: number; uids: string[] }> = [];
  const ownValues: Partial<Record<ReconcileTable, Map<string, string>>> = {};
  let incoming = 0;
  let opened = 0;

  for (const tbl of RECONCILE_TABLES) {
    for (const bucket of differingBuckets(own[tbl], peer[tbl])) {
      if (opened >= PASS_BUCKET_BUDGET || repairs.length >= PASS_ROW_BUDGET) break;
      opened++;
      const doc = await client.getDoc(bucketPath(peerRole, tbl, bucket)).catch(() => null);
      let peerUids: string[] = [];
      try { peerUids = JSON.parse(String(doc?.fields.uids ?? '[]')) as string[]; } catch { peerUids = []; }
      const theirs = new Set(peerUids);
      const mine = ownBuckets[tbl][bucket]!;
      const missingHere = missingFromMine(peerUids, mine);
      incoming += missingHere.length;
      if (missingHere.length) asks.push({ tbl: tbl as RepairTable, bucket, uids: missingHere });
      for (const uid of mine) {
        if (theirs.has(uid) || repairs.length >= PASS_ROW_BUDGET) continue;
        const key = `${tbl}:${uid}`;
        const row = throttle[key];
        if (row && row.tries >= ROW_MAX_TRIES) continue;
        if (row && nowMs - row.at < ROW_THROTTLE_MS) continue;
        repairs.push({ tbl, rowUid: uid });
        throttle[key] = { at: nowMs, tries: (row?.tries ?? 0) + 1 };
      }
      // A row both devices hold but whose compared VALUE disagrees: repair it by re-sending what produces that number.
      if (VALUE_COLUMNS[tbl]) {
        let peerVals = new Map<string, string>();
        try { peerVals = new Map(JSON.parse(String(doc?.fields.vals ?? '[]')) as Array<[string, string]>); } catch { peerVals = new Map(); }
        ownValues[tbl] ??= await valuesByUid(db, tbl);
        const mineVals = ownValues[tbl]!;
        for (const uid of mine) {
          if (repairs.length >= PASS_ROW_BUDGET) break;
          const mineFp = mineVals.get(uid);
          const peerFp = peerVals.get(uid);
          if (mineFp === undefined || peerFp === undefined || mineFp === peerFp) continue;
          for (const produced of await producersOf(db, tbl, uid)) {
            if (repairs.length >= PASS_ROW_BUDGET) break;
            const key = `${produced.tbl}:${produced.rowUid}`;
            const seen = throttle[key];
            if (seen && (seen.tries >= ROW_MAX_TRIES || nowMs - seen.at < ROW_THROTTLE_MS)) continue;
            repairs.push(produced);
            throttle[key] = { at: nowMs, tries: (seen?.tries ?? 0) + 1 };
          }
        }
      }
    }
    if (opened >= PASS_BUCKET_BUDGET || repairs.length >= PASS_ROW_BUDGET) break;
  }

  // The ask, written before anything is applied: a peer that is online answers on its next exchange tick, and a device
  // that is not online leaves the request sitting there for when it is. A request that does not validate is dropped
  // rather than written half-formed.
  const askOutcome = await writeRepairRequests(client, role, asks, generation, new Date(nowMs).toISOString());
  const requested = askOutcome.requested;

  // The other half of the pull: answer what the peer asked for, then apply what it answered. Best-effort by design — a
  // transfer that fails must not fail the pass, and the request stays in place for the next one. The apply runs through
  // the same merge as the bootstrap, so a row that arrives twice lands the same way and a locally-changed row is kept.
  let answered = 0; let appliedRows = 0;
  const stamp = new Date(nowMs).toISOString();
  try { answered = (await answerInbox(db, client, role, stamp)).answered; } catch { /* the next pass asks again */ }
  try { appliedRows = (await applyAnswer(db, client, role, stamp)).applied; } catch { /* the answer stays for the next pass */ }

  const repaired = repairs.length ? await reJournalOwnedRows(db, repairs) : 0;
  if (repairs.length) await putSetting(db, THROTTLE_KEY, JSON.stringify(throttle));

  // Rows this device still holds after the attempt budget: the only thing a person may need to see.
  const unresolved = await unresolvedFromStore(db);
  await putSetting(db, STATUS_KEY, JSON.stringify({ at: new Date(nowMs).toISOString(), repaired, incoming, unresolved }));
  await putSetting(db, `${STATUS_KEY}_at`, String(nowMs));
  const differing = RECONCILE_TABLES.reduce((n, tbl) => n + differingBuckets(own[tbl], peer[tbl]).length, 0);
  // Name the rows, not only count them: the row a person can recognise turns «where is the 980» into a line he can read,
  // and it needs no file from him. Bounded per side, both directions, and a clean pass says so in words.
  const differingByTable = differingByTableCounts(repairs, asks);
  const differingRows: Array<{ tbl: string; uid: string; name: string | null; side: 'here' | 'there' }> = [];
  for (const row of differingRowSample(repairs, asks)) differingRows.push({ ...row, name: await rowName(db, row.tbl, row.uid) });
  await writeStatus({ gate: 'ran', ownGeneration: generation, peerGeneration, peerDigestAgeMs, ownPending, peerPending,
    differingBuckets: differing, differingSections: sectionsApart, bucketsOpened: opened, repairs: repaired, incoming, requested,
    answered, applied: appliedRows, differingByTable, differingRows,
    summary: differingRowsSummary(differingRows, differingByTable) });
  return { repaired, incoming, unresolved };
}

/** Rows given up on, grouped by table, from the throttle store — what the card names when it cannot resolve something. */
export async function unresolvedFromStore(db: ADb): Promise<UnresolvedRow[]> {
  const throttle = await readThrottle(db);
  const counts = new Map<ReconcileTable, number>();
  for (const [key, row] of Object.entries(throttle)) {
    if (!row || row.tries < ROW_MAX_TRIES) continue;
    const tbl = key.split(':')[0] as ReconcileTable;
    if (!RECONCILE_TABLES.includes(tbl)) continue;
    counts.set(tbl, (counts.get(tbl) ?? 0) + 1);
  }
  return [...counts.entries()].map(([tbl, count]) => ({ tbl, count }));
}

/**
 * Record a pass that never reached the store — the caller refused to build a client because the device is not verified or
 * has no config. Without this the record froze at the last pass that did run, and the diagnostics could not say why the
 * pass stopped happening at all.
 */
export async function recordPassGate(db: ADb, gate: 'peer-offline' | 'throttled' | 'queue-busy' | 'peer-digest-stale',
  generation: number): Promise<void> {
  const record: PassStatus = { at: new Date().toISOString(), gate, ownGeneration: generation, peerGeneration: null,
    peerDigestAgeMs: null, ownPending: null, peerPending: null, differingBuckets: null, bucketsOpened: null,
    repairs: null, incoming: null, requested: null };
  await putSetting(db, PASS_STATUS_KEY, JSON.stringify(record)).catch(() => undefined);
}

/** Forget a row's attempts: called when the peer digest changes, so a repaired shop is retried from scratch. */
export async function clearThrottle(db: ADb): Promise<void> { await putSetting(db, THROTTLE_KEY, '{}'); }
