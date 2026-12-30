/**
 * The sync diagnostic recorder — deliberately removable.
 *
 * He asked for something inside the product that says what is failing, to be taken out once it works. So: one structured
 * line per sync attempt (and per gate that blocked one), a ring buffer in memory and a capped file on disk, nothing that
 * touches the network and nothing that changes what sync does. `setSyncDiagEnabled(false)` stops it and drops what it
 * holds; deleting this file and its two call sites removes it completely.
 *
 * Nothing here may hold a credential, a token, an email, a phone number or a customer's name: `maskDiag` strips those
 * before a line is kept, and callers only pass counts, names of gates, and error text.
 */
import fs from 'node:fs';
import type { ADb } from '../database/adb';
import { tableCounts } from './compare';

export type SyncDiagOutcome = 'ok' | 'ok-with-errors' | 'blocked' | 'failed' | 'idle';
export interface SyncDiagLine {
  at: string;
  /** which named step it reached or was blocked by: config, pairing, identity, exchange, licence, backoff, idle */
  gate: string;
  outcome: SyncDiagOutcome;
  sent?: number;
  received?: number;
  bytes?: number;
  ms?: number;
  /** the raw error, masked, never the customer's data */
  error?: string;
  /** the state values that identify which gate is closed */
  bootstrap?: string;
  detail?: string | null;
  shopId?: boolean;
  session?: boolean;
  listener?: string;
  closedWaiting?: number;
  openWaiting?: number;
  waitingCandidates?: number;
  waitingResolved?: number;
}
const MAX_LINES = 200;                 // in memory
const MAX_FILE_BYTES = 128 * 1024;     // on disk
const KEEP_ON_TRIM = 100;
let enabled = true;
let filePath: string | null = null;
let lines: SyncDiagLine[] = [];
let lastIdle = '';                     // consecutive identical idle ticks are recorded once
let onLine: ((line: SyncDiagLine) => void) | null = null;
let onEnabledChange: ((value: boolean) => void) | null = null;
let retainLocally = true;

/** Configure the local ring/file sink, or forward worker records to the main process's sink. */
export const configureSyncDiag = (o: {
  filePath?: string | null; enabled?: boolean;
  onLine?: ((line: SyncDiagLine) => void) | null;
  onEnabledChange?: ((value: boolean) => void) | null;
  retainLocally?: boolean;
}): void => {
  try {
    if (o.filePath !== undefined) filePath = o.filePath;
    if (o.onLine !== undefined) onLine = o.onLine;
    if (o.onEnabledChange !== undefined) onEnabledChange = o.onEnabledChange;
    if (o.retainLocally !== undefined) retainLocally = o.retainLocally;
    if (o.enabled !== undefined) enabled = o.enabled;
    if (!enabled) clearSyncDiag();
  } catch { /* diagnostics never throw into sync */ }
};

export const syncDiagOn = (): boolean => enabled;

/** Off means off: nothing is kept, nothing is written, and what was kept is dropped. */
export const setSyncDiagEnabled = (on: boolean): void => {
  enabled = on;
  if (!on) clearSyncDiag();
  try { onEnabledChange?.(on); } catch { /* diagnostics never throw into sync */ }
};

/** Empty the buffer and the file, leaving the recorder on: the card's «تفريغ» button. */
export const clearSyncDiagBuffer = (): void => clearSyncDiag();
const clearSyncDiag = (): void => {
  lines = []; lastIdle = '';
  try { if (filePath) fs.rmSync(filePath, { force: true }); } catch { /* ignore */ }
};

/** Emails, phone numbers, long digit runs and long hex blobs never reach a line. */
export const maskDiag = (text: string): string => String(text ?? '')
  .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer •••')
  .replace(/\b((?:access[ _-]?token|refresh[ _-]?token|id[ _-]?token|client[ _-]?secret|api[ _-]?key))\s*[:=]\s*["']?[^"'&,\s}]+/gi, '$1=•••')
  .replace(/\bGOCSPX-[A-Za-z0-9_-]{12,}/g, '•••')
  .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '•••')
  .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '•••')
  .replace(/\b\+?\d[\d\s-]{5,}\b/g, '•••')
  .replace(/\b[0-9a-f]{24,}\b/gi, '•••')
  .slice(0, 300);

const format = (l: SyncDiagLine): string => {
  const bits = [l.at, l.gate, l.outcome];
  if (l.ms !== undefined) bits.push(`${l.ms}ms`);
  if (l.sent !== undefined || l.received !== undefined) bits.push(`sent=${l.sent ?? 0} recv=${l.received ?? 0}`);
  if (l.bytes !== undefined) bits.push(`bytes=${l.bytes}`);
  if (l.closedWaiting !== undefined || l.openWaiting !== undefined) bits.push(`waiting-closed=${l.closedWaiting ?? 0} waiting-open=${l.openWaiting ?? 0} waiting-resolved=${l.waitingResolved ?? 0}/${l.waitingCandidates ?? 0}`);
  bits.push(`boot=${l.bootstrap ?? '?'}${l.detail ? `/${l.detail}` : ''}`);
  bits.push(`shop=${l.shopId === undefined ? '?' : l.shopId ? 'yes' : 'no'} session=${l.session === undefined ? '?' : l.session ? 'yes' : 'no'}`);
  if (l.listener) bits.push(`listener=${l.listener}`);
  if (l.error) bits.push(`err=${l.error}`);
  return bits.join(' | ');
};

/** One line. Cheap: an array push and, at most, an append to a capped file. */
export const recordSyncDiag = (line: Omit<SyncDiagLine, 'at'> & { at?: string }): void => {
  if (!enabled) return;
  try {
    if (line.outcome === 'idle') {
      const key = `${line.gate}:${line.bootstrap}:${line.detail ?? ''}:${line.shopId}:${line.session}`;
      if (key === lastIdle) return;    // an idle tick that says the same thing adds nothing
      lastIdle = key;
    } else lastIdle = '';
    const full: SyncDiagLine = { ...line, at: line.at ?? new Date().toISOString(), error: line.error ? maskDiag(line.error) : undefined };
    if (retainLocally) {
      lines.push(full);
      if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
    }
    try { onLine?.(full); } catch { /* a remote diagnostics sink never blocks sync */ }
    if (!filePath) return;
    try {
      const st = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
      if (st && st.size > MAX_FILE_BYTES) fs.writeFileSync(filePath, lines.slice(-KEEP_ON_TRIM).map(format).join('\n') + '\n');
      else fs.appendFileSync(filePath, format(full) + '\n');
    } catch { /* a diagnostic that cannot be written must never break a sync */ }
  } catch { /* ignore */ }
};

/** The last N lines, newest last, for the settings screen. */
export const syncDiagTail = (n = 50): SyncDiagLine[] => lines.slice(-Math.max(1, n));

/**
 * Read-only snapshot of the local sync queues and merge tables for the diagnostic export.
 * This runs on the device where SQLCipher is open; callers must never try to inspect the DB file externally.
 * Values originating in queued rows or conflict details are JSON-escaped before rendering.
 */
export async function syncDiagFacts(db: ADb): Promise<string> {
  try {
    const lines = ['الحقائق'];
    const show = (value: unknown): string => JSON.stringify(value === undefined ? null : value);
    const waiting = await db.all<{ tbl: string; column_name: string | null; n: number }>(
      'SELECT tbl, column_name, COUNT(*) AS n FROM sync_waiting WHERE closed_at IS NULL GROUP BY 1,2 ORDER BY 3 DESC');
    lines.push('الصفوف المنتظرة حسب الجدول والمرجع:');
    lines.push(...(waiting.length ? waiting.map((r) => `  ${show(r.tbl)} | ${show(r.column_name)} | ${Number(r.n)}`) : ['  لا يوجد']));

    const ledger = await db.all<{ tbl: string; ref_type: unknown; ref_id: unknown; n: number; amount: number | null }>(
      `SELECT tbl,
         CASE WHEN json_valid(row) THEN json_extract(row, '$.ref_type') END AS ref_type,
         CASE WHEN json_valid(row) THEN json_extract(row, '$.ref_id') END AS ref_id,
         COUNT(*) AS n,
         SUM(CASE WHEN json_valid(row) THEN CAST(json_extract(row, '$.amount') AS INTEGER) ELSE 0 END) AS amount
       FROM sync_waiting
       WHERE closed_at IS NULL AND tbl IN ('capital_transactions', 'profit_transactions', 'stock_movements')
       GROUP BY 1,2,3 ORDER BY 4 DESC`);
    lines.push('تفاصيل المبالغ المنتظرة حسب نوع ومرجع الحركة:');
    lines.push(...(ledger.length ? ledger.map((r) => `  ${show(r.tbl)} | النوع=${show(r.ref_type)} | المرجع=${show(r.ref_id)} | عدد=${Number(r.n)} | المجموع=${Number(r.amount ?? 0)}`) : ['  لا يوجد']));

    // Compare only the two money ledgers requested. This is an exact tuple diagnostic, not a repair or a write.
    const moneyMatches: Array<{ tbl: string; waiting: number; already_present: number; already_present_sum: number; missing: number; missing_sum: number }> = [];
    for (const tbl of ['capital_transactions', 'profit_transactions'] as const) {
      const result = await db.get<{ waiting: number; already_present: number; already_present_sum: number; missing: number; missing_sum: number }>(
        `WITH w AS (
           SELECT CAST(json_extract(row, '$.amount') AS INTEGER) AS amt,
                  json_extract(row, '$.kind') AS kind,
                  json_extract(row, '$.created_at') AS at
             FROM sync_waiting WHERE closed_at IS NULL AND tbl = ?
         ), m AS (
           SELECT w.amt, EXISTS (
             SELECT 1 FROM ${tbl} c
              WHERE c.amount = w.amt AND c.kind = w.kind AND c.created_at = w.at
           ) AS there
             FROM w
         )
         SELECT COUNT(*) AS waiting,
                COALESCE(SUM(there), 0) AS already_present,
                COALESCE(SUM(CASE WHEN there = 1 THEN amt ELSE 0 END), 0) AS already_present_sum,
                COALESCE(SUM(CASE WHEN there = 0 THEN 1 ELSE 0 END), 0) AS missing,
                COALESCE(SUM(CASE WHEN there = 0 THEN amt ELSE 0 END), 0) AS missing_sum
           FROM m`, tbl);
      moneyMatches.push({ tbl, waiting: Number(result?.waiting ?? 0), already_present: Number(result?.already_present ?? 0), already_present_sum: Number(result?.already_present_sum ?? 0), missing: Number(result?.missing ?? 0), missing_sum: Number(result?.missing_sum ?? 0) });
    }
    lines.push('مطابقة الحركات المالية المنتظرة مع الموجود على الجهاز:');
    lines.push(...moneyMatches.map((r) => `  ${show(r.tbl)} | منتظرة=${r.waiting} | موجودة=${r.already_present} | مجموع الموجود=${r.already_present_sum} | غير موجودة=${r.missing} | مجموع غير الموجودة=${r.missing_sum}`));
    lines.push('المطابقة دقيقة حسب المبلغ والنوع ووقت الإنشاء فقط؛ الحركات المنفصلة المتطابقة تمامًا قد لا يمكن تمييزها، لذلك هذه أرقام تشخيصية ولا تعني تطبيق الصفوف تلقائيًا.');

    const parents = await db.all<{ tbl: string; column_name: string; parent_id: unknown; n: number }>(
      `SELECT tbl, column_name,
         CASE WHEN json_valid(row) THEN json_extract(row, '$.' || column_name) END AS parent_id,
         COUNT(*) AS n
       FROM sync_waiting WHERE closed_at IS NULL AND column_name IS NOT NULL
       GROUP BY 1,2,3 ORDER BY 4 DESC`);
    lines.push('المراجع الأب المفقودة:');
    lines.push(...(parents.length ? parents.map((r) => `  ${show(r.tbl)} | ${show(r.column_name)}=${show(r.parent_id)} | ${Number(r.n)}`) : ['  لا يوجد']));

    const rejectedCount = Number((await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sync_conflict WHERE reason = 'rejected' AND resolved_at IS NULL"))?.n ?? 0);
    const rejected = await db.all<{ tbl: string; remote_id: number; detail: string | null }>(
      "SELECT tbl, remote_id, substr(detail, 1, 120) AS detail FROM sync_conflict WHERE reason = 'rejected' AND resolved_at IS NULL ORDER BY id DESC LIMIT 10");
    lines.push(`الصفوف المرفوضة غير المحلولة: ${rejectedCount}`);
    lines.push(...(rejected.length ? rejected.map((r) => `  ${show(r.tbl)} | المعرّف=${Number(r.remote_id)} | التفاصيل=${show(r.detail)}`) : ['  لا يوجد']));

    // The reconciliation pass records every run, including the ones a gate stopped, so this export names the gate
    // instead of leaving us to guess why two devices are not converging.
    const passRaw = (await db.get<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'sync_auto_reconcile_pass'"))?.value ?? null;
    lines.push('آخر دورة مصالحة تلقائية:');
    if (!passRaw) lines.push('  لم تُسجل بعد (لم تعمل دورة على هذه النسخة)');
    else {
      try {
        const p = JSON.parse(passRaw) as Record<string, unknown>;
        const age = typeof p.peerDigestAgeMs === 'number' ? `${Math.round(Number(p.peerDigestAgeMs) / 1000)} ثانية` : 'غير معروف';
        lines.push(`  الوقت=${show(p.at)} | البوابة=${show(p.gate)}`);
        lines.push(`  جيلي=${show(p.ownGeneration)} | جيل الطرف الآخر=${show(p.peerGeneration)} | عمر بصمة الطرف الآخر=${age}`);
        lines.push(`  طابوري=${show(p.ownPending)} | طابور الطرف الآخر=${show(p.peerPending)}`);
        const phoneState = (await db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'sync_control_phone_state'"))?.value ?? null;
        lines.push(`  حالة الهاتف في سجل التحكم=${show(phoneState)}`);
        lines.push(`  buckets مختلفة=${show(p.differingBuckets)} | buckets مفتوحة=${show(p.bucketsOpened)} | صفوف أُعيد إرسالها=${show(p.repairs)} | صفوف عند الطرف الآخر=${show(p.incoming)}`);
      } catch { lines.push(`  ${passRaw}`); }
    }

    const deferred = Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_deferred'))?.n ?? 0);
    const unreported = Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_report WHERE seen_at IS NULL'))?.n ?? 0);
    lines.push(`صفوف مؤجلة: ${deferred}`);
    lines.push(`تقارير غير معروضة: ${unreported}`);

    const money = await db.get<{ capital_rows: number; drawer: number; profit_rows: number; profit: number }>(
      `SELECT
         (SELECT COUNT(*) FROM capital_transactions) AS capital_rows,
         (SELECT COALESCE(SUM(amount), 0) FROM capital_transactions) AS drawer,
         (SELECT COUNT(*) FROM profit_transactions) AS profit_rows,
         (SELECT COALESCE(SUM(amount), 0) FROM profit_transactions) AS profit`);
    lines.push(`حركات الدرج=${Number(money?.capital_rows ?? 0)} | مجموع الدرج=${Number(money?.drawer ?? 0)}`);
    lines.push(`حركات الأرباح=${Number(money?.profit_rows ?? 0)} | مجموع الأرباح=${Number(money?.profit ?? 0)}`);

    const capitalRows = await db.all<{ amount: number; kind: string; created_at: string }>(
      'SELECT amount, kind, created_at FROM capital_transactions ORDER BY ABS(amount) DESC, amount DESC, kind, created_at');
    lines.push('capital_transactions (amount | kind | created_at):');
    lines.push(...(capitalRows.length ? capitalRows.map((r) => `  ${Number(r.amount)} | ${show(r.kind)} | ${show(r.created_at)}`) : ['  لا يوجد']));

    const profitRows = await db.all<{ amount: number; kind: string; created_at: string }>(
      'SELECT amount, kind, created_at FROM profit_transactions ORDER BY ABS(amount) DESC, amount DESC, kind, created_at');
    lines.push('profit_transactions (amount | kind | created_at):');
    lines.push(...(profitRows.length ? profitRows.map((r) => `  ${Number(r.amount)} | ${show(r.kind)} | ${show(r.created_at)}`) : ['  لا يوجد']));

    const paymentRows = await db.all<{ repair_uid: string | null; amount: number; paid_at: string; deleted_at: string | null }>(
      `SELECT (SELECT u.uid FROM sync_uid u WHERE u.tbl = 'repairs' AND u.local_id = p.repair_id) AS repair_uid,
              p.amount, p.paid_at, p.deleted_at FROM repair_payments p
        ORDER BY repair_uid, p.amount, p.paid_at, p.deleted_at`);
    lines.push('repair_payments (repair uid | amount | paid_at | deleted_at):');
    lines.push(...(paymentRows.length ? paymentRows.map((r) => `  ${show(r.repair_uid)} | ${Number(r.amount)} | ${show(r.paid_at)} | ${show(r.deleted_at)}`) : ['  لا يوجد']));

    const stockRows = await db.all<{ item_uid: string | null; change_qty: number; reason: string; created_at: string }>(
      `SELECT (SELECT u.uid FROM sync_uid u WHERE u.tbl = 'items' AND u.local_id = m.item_id) AS item_uid,
              m.change_qty, m.reason, m.created_at FROM stock_movements m
        ORDER BY item_uid, m.change_qty, m.reason, m.created_at`);
    lines.push('stock_movements (item uid | change_qty | reason | created_at):');
    lines.push(...(stockRows.length ? stockRows.map((r) => `  ${show(r.item_uid)} | ${Number(r.change_qty)} | ${show(r.reason)} | ${show(r.created_at)}`) : ['  لا يوجد']));

    lines.push(`صفوف مغلقة كموجودة مسبقًا: ${Number((await db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sync_waiting WHERE closed_reason = 'already-present'"))?.n ?? 0)}`);
    lines.push('عدد الصفوف في جداول المزامنة:');
    const tables = await tableCounts(db);
    lines.push(...tables.map((r) => `  ${show(r.tbl)} | صفوف=${r.rows} | محذوفة=${r.deleted} | مجموعات مكررة=${r.duplicates}`));
    return lines.join('\n');
  } catch {
    return 'الحقائق\nتعذر قراءة تفاصيل قاعدة بيانات المزامنة.';
  }
}

/** The whole buffer as text, for the export button. */
export const syncDiagText = (n = MAX_LINES): string => lines.slice(-n).map(format).join('\n');
