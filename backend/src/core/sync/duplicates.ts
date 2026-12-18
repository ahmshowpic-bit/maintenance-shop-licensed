/**
 * The same repair, entered on both devices.
 *
 * Every device numbers its own repairs from its own counter, and the exchange matches a row by the identity that device
 * gave it. So one repair typed on the phone and again on the computer becomes two rows with two codes — DV-0009 and
 * DV-0173 for the same customer, device and fault — and the money recorded against it is split between them.
 *
 * Nothing here merges anything. This only looks, records what it found, and answers the screen: he asked to be told
 * about it as a banner when the app opens, and to decide himself. A pair he leaves is never raised again.
 */
import type { ADb } from '../database/adb';
import { displayDeviceCode } from '../../../../shared/deviceCode';

export interface DuplicatePair {
  id: number;
  tbl: 'repairs';
  aId: number;
  bId: number;
  /** the two codes as he knows them: «DV-0009», «PC-0173» */
  aLabel: string;
  bLabel: string;
  /** the customer both copies name, so the banner can say who it is about */
  customer: string;
  score: 'exact' | 'close';
  at: string;
}

/** «جوزيف» and «جوزيف » and «جوزيف  محمد» are the same person typed differently. */
const norm = (s: unknown): string => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const day = (iso: unknown): string => String(iso ?? '').slice(0, 10);

interface Row {
  id: number; customer_id: number | null; device_model: string | null; problem: string | null;
  total: number; received_at: string; device_code: string; code_prefix: string | null; code_number: number | null;
  customer_name: string | null;
}

/**
 * Looks for pairs and records them. Idempotent: a pair already known keeps its row and its decision, so a pair he left
 * does not come back. Returns how many pairs are still open for him.
 */
export async function detectDuplicates(db: ADb): Promise<number> {
  const rows = await db.all<Row>(
    `SELECT r.id, r.customer_id, r.device_model, r.problem, r.total, r.received_at, r.device_code, r.code_prefix, r.code_number,
            c.name AS customer_name
       FROM repairs r LEFT JOIN customers c ON c.id = r.customer_id
      WHERE r.deleted_at IS NULL`);
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = `${norm(r.customer_name)}|${norm(r.device_model)}|${norm(r.problem)}`;
    // a repair with no customer or no fault cannot be told apart from another one; it is never paired on a guess
    if (!norm(r.customer_name) || !norm(r.problem)) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!, b = list[j]!;
        const exact = day(a.received_at) === day(b.received_at) && Number(a.total) === Number(b.total);
        const [lo, hi] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
        await db.run('INSERT OR IGNORE INTO sync_duplicate (tbl, a_id, b_id, score) VALUES (?, ?, ?, ?)',
          'repairs', lo, hi, exact ? 'exact' : 'close');
      }
    }
  }
  return duplicateCount(db);
}

export const duplicateCount = async (db: ADb): Promise<number> =>
  (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_duplicate WHERE decided_at IS NULL'))?.n ?? 0;

/** The open pairs, in his words, for the banner. Newest pair first, and a pair whose rows are gone is skipped. */
export async function openDuplicates(db: ADb, limit = 20): Promise<DuplicatePair[]> {
  const pairs = await db.all<{ id: number; a_id: number; b_id: number; score: 'exact' | 'close'; at: string }>(
    'SELECT id, a_id, b_id, score, at FROM sync_duplicate WHERE decided_at IS NULL AND tbl = ? ORDER BY id DESC LIMIT ?', 'repairs', limit);
  const out: DuplicatePair[] = [];
  for (const p of pairs) {
    const a = await db.get<Row>('SELECT id, device_code, code_prefix, code_number, customer_id FROM repairs WHERE id = ? AND deleted_at IS NULL', p.a_id);
    const b = await db.get<Row>('SELECT id, device_code, code_prefix, code_number, customer_id FROM repairs WHERE id = ? AND deleted_at IS NULL', p.b_id);
    // one of the two is gone (deleted here, or folded): the pair is answered, not shown
    if (!a || !b) { await db.run("UPDATE sync_duplicate SET decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), decision = 'left' WHERE id = ?", p.id); continue; }
    const customer = await db.get<{ name: string }>('SELECT name FROM customers WHERE id = ?', b.customer_id ?? a.customer_id ?? 0);
    out.push({
      id: p.id, tbl: 'repairs', aId: a.id, bId: b.id,
      aLabel: displayDeviceCode(a.device_code, a.code_prefix, a.code_number),
      bLabel: displayDeviceCode(b.device_code, b.code_prefix, b.code_number),
      customer: customer?.name ?? '', score: p.score, at: p.at,
    });
  }
  return out;
}

/** «سيبهم»: the pair is answered and never raised again. Nothing is changed. */
export async function leaveDuplicates(db: ADb, id: number): Promise<{ left: true }> {
  const r = await db.run("UPDATE sync_duplicate SET decided_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), decision = 'left' WHERE id = ? AND decided_at IS NULL", id);
  if (!r.changes) throw new Error('DUPLICATE_NOT_FOUND');
  return { left: true };
}

/** What the merge will actually do, so he sees it before he says yes. Read-only. */
export interface DuplicatePlan {
  survivor: { id: number; label: string; customerId: number | null };
  other: { id: number; label: string; customerId: number | null };
  /** parts and payments only the losing copy has: these move to the survivor */
  partsToMove: Array<{ id: number; itemId: number; quantity: number }>;
  paymentsToMove: Array<{ id: number; amount: number; paidAt: string }>;
  /** the same part or the same payment on both copies: one is kept, the other goes with the losing copy */
  partsDropped: number;
  paymentsDropped: number;
  /** contact details the losing copy's customer has and the survivor's does not: copied across */
  contactToCopy: Array<{ column: string; value: string }>;
  /** money the losing copy put in the book, which is reversed when it is removed */
  money: { capital: number; profit: number };
}

interface PartRow { id: number; repair_id: number; item_id: number; quantity: number }
interface PayRow { id: number; repair_id: number; amount: number; paid_at: string }

/**
 * The plan for one pair. The survivor is the copy he made first (earlier received day, then the smaller id), because that
 * is the one the customer was told about; the other one is the duplicate.
 */
export async function planDuplicate(db: ADb, id: number): Promise<DuplicatePlan> {
  const pair = await db.get<{ a_id: number; b_id: number; decided_at: string | null }>('SELECT a_id, b_id, decided_at FROM sync_duplicate WHERE id = ? AND tbl = ?', id, 'repairs');
  if (!pair) throw new Error('DUPLICATE_NOT_FOUND');
  if (pair.decided_at) throw new Error('DUPLICATE_ALREADY_ANSWERED');
  const both = await db.all<Row & { received_at: string; repair_number: number }>('SELECT id, customer_id, device_code, code_prefix, code_number, received_at, repair_number FROM repairs WHERE id IN (?, ?) AND deleted_at IS NULL', pair.a_id, pair.b_id);
  if (both.length !== 2) throw new Error('DUPLICATE_ROWS_GONE');
  // the old copy keeps its number (DV-0009 survives); the newer duplicate is removed and reversed
  const [first, second] = both.sort((x, y) => (x.repair_number - y.repair_number) || (x.id - y.id));
  const survivor = first!, other = second!;

  const sParts = await db.all<PartRow>('SELECT id, repair_id, item_id, quantity FROM repair_items WHERE repair_id = ?', survivor.id);
  const oParts = await db.all<PartRow>('SELECT id, repair_id, item_id, quantity FROM repair_items WHERE repair_id = ?', other.id);
  const partsToMove: DuplicatePlan['partsToMove'] = [];
  let partsDropped = 0;
  for (const p of oParts) {
    const same = sParts.some((s) => s.item_id === p.item_id && Number(s.quantity) === Number(p.quantity));
    if (same) partsDropped++; else partsToMove.push({ id: p.id, itemId: p.item_id, quantity: p.quantity });
  }

  const sPays = await db.all<PayRow>('SELECT id, repair_id, amount, paid_at FROM repair_payments WHERE repair_id = ? AND deleted_at IS NULL', survivor.id);
  const oPays = await db.all<PayRow>('SELECT id, repair_id, amount, paid_at FROM repair_payments WHERE repair_id = ? AND deleted_at IS NULL', other.id);
  const paymentsToMove: DuplicatePlan['paymentsToMove'] = [];
  let paymentsDropped = 0;
  for (const p of oPays) {
    // the same payment recorded on both copies is the same cash: an exact amount and time is one payment, nothing else
    const same = sPays.some((s) => Number(s.amount) === Number(p.amount) && s.paid_at === p.paid_at);
    if (same) paymentsDropped++; else paymentsToMove.push({ id: p.id, amount: p.amount, paidAt: p.paid_at });
  }

  const contactToCopy: DuplicatePlan['contactToCopy'] = [];
  if (other.customer_id && other.customer_id !== survivor.customer_id) {
    const from = await db.get<Record<string, unknown>>('SELECT phone, notes FROM customers WHERE id = ?', other.customer_id);
    const to = await db.get<Record<string, unknown>>('SELECT phone, notes FROM customers WHERE id = ?', survivor.customer_id ?? 0);
    for (const column of ['phone', 'notes']) {
      const theirs = typeof from?.[column] === 'string' ? String(from[column]).trim() : '';
      const ours = typeof to?.[column] === 'string' ? String(to[column]).trim() : '';
      if (theirs && !ours) contactToCopy.push({ column, value: theirs });
    }
  }

  const money = await db.get<{ capital: number; profit: number }>(
    `SELECT COALESCE(SUM(CASE WHEN kind = 'capital' THEN amount ELSE 0 END), 0) AS capital,
            COALESCE(SUM(CASE WHEN kind = 'profit' THEN amount ELSE 0 END), 0) AS profit
       FROM capital_transactions WHERE ref_type = 'repair' AND ref_id = ?`, other.id)
    .then(async (c) => ({
      capital: Number(c?.capital ?? 0),
      profit: Number((await db.get<{ profit: number }>(
        `SELECT COALESCE(SUM(amount), 0) AS profit FROM profit_transactions WHERE ref_type = 'repair' AND ref_id = ?`, other.id))?.profit ?? 0),
    }));

  return {
    survivor: { id: survivor.id, label: displayDeviceCode(survivor.device_code, survivor.code_prefix, survivor.code_number), customerId: survivor.customer_id },
    other: { id: other.id, label: displayDeviceCode(other.device_code, other.code_prefix, other.code_number), customerId: other.customer_id },
    partsToMove, paymentsToMove, partsDropped, paymentsDropped, contactToCopy, money,
  };
}
