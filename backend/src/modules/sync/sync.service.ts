/**
 * The exchange with the phone, from this program's side: what is waiting, what he still has to answer, and the run itself.
 * The engine is in core/sync; this is the part the window and the router talk to.
 *
 * The folder on Google Drive is injected (`drive`), so the real Electron/Drive implementation is used in the program and a
 * plain object in the proofs — the code path is the same one.
 */
import { AppError } from '../../core/errors';
import type { Db } from '../../core/database/connection';
import { NodeADb } from '../../core/database/adb-node';
import { pendingCount } from '../../core/database/changeLog';
import { syncOnce } from '../../core/sync/transport';
import {
  differingFields, openConflictCount, openConflicts, openNoticeCount, openNotices, resolveConflict, resolveNotice,
  type ConflictField,
} from '../../core/sync/conflicts';
import { displayDeviceCode } from '../../../../shared/deviceCode';

/** The folder the two devices exchange packets through: the app's hidden Drive folder, or a stand-in in a proof. */
export interface SyncDrivePort {
  get(name: string): Promise<string | null>;
  put(name: string, body: string): Promise<void>;
}

export interface SyncSkipped { tbl: string; remoteId: number; why: string }
export interface SyncRunResult {
  sent: number; acknowledged: number; received: number; updated: number;
  questions: number; pending: number; conflicts: number; notices: number;
  skipped: SyncSkipped[];
}
export interface SyncStatus { pending: number; conflicts: number; notices: number }
export interface SyncConflictDto {
  id: number; tbl: string; remoteId: number; localId: number; reason: 'changed-here' | 'missing-reference'; at: string;
  fields: ConflictField[];
  /** the row in his words: «جهاز في الإصلاح: MB-0001», «عميل: محمد» */
  label: string;
}
export interface SyncNoticeDto { id: number; tbl: string; remoteId: number; localId: number | null; at: string; label: string }

const sum = (m: Record<string, number> | undefined): number => Object.values(m ?? {}).reduce((s, n) => s + n, 0);

/** How the row is named in a question, using the value this device holds. */
const labelOf = (tbl: string, row: Record<string, unknown> | null): string => {
  if (!row) return '';
  const s = (k: string): string => (typeof row[k] === 'string' ? (row[k] as string) : '');
  if (tbl === 'repairs') return displayDeviceCode(s('device_code'), s('code_prefix'), Number(row.code_number) || null);
  if (tbl === 'customers' || tbl === 'suppliers' || tbl === 'items' || tbl === 'technicians') return s('name');
  if (tbl === 'device_models') return s('name');
  if (tbl === 'categories') return s('name');
  return '';
};

export class SyncService {
  private running: Promise<SyncRunResult> | null = null;
  constructor(private readonly o: { db: Db; device: string; peer: string; drive: () => SyncDrivePort | null }) {}

  private adb(): NodeADb { return new NodeADb(this.o.db); }

  async status(): Promise<SyncStatus> {
    const db = this.adb();
    return { pending: await pendingCount(db), conflicts: await openConflictCount(db), notices: await openNoticeCount(db) };
  }

  /** One exchange. Safe to call on every open: a second run in the same moment joins the first instead of stacking. */
  async run(): Promise<SyncRunResult> {
    if (this.running) return this.running;
    this.running = this.exchange().finally(() => { this.running = null; });
    return this.running;
  }

  private async exchange(): Promise<SyncRunResult> {
    const drive = this.o.drive();
    if (!drive) throw new AppError('CONFLICT', 'الجهاز مش مربوط بحساب Google، اربطه من كارت النسخ الاحتياطي', 409);
    const db = this.adb();
    const store = { put: (n: string, b: string) => drive.put(n, b), get: (n: string) => drive.get(n) };
    const summary = await syncOnce(db, { device: this.o.device, peer: this.o.peer, store });
    const applied = summary.applied;
    return {
      sent: summary.sent,
      acknowledged: summary.acknowledged,
      received: sum(applied?.inserted) + sum(applied?.updated),
      updated: sum(applied?.updated),
      questions: applied?.conflicts.length ?? 0,
      pending: await pendingCount(db),
      conflicts: await openConflictCount(db),
      notices: await openNoticeCount(db),
      skipped: (applied?.skipped ?? []).map((s) => ({ tbl: s.tbl, remoteId: s.remoteId, why: s.why })),
    };
  }

  async conflicts(): Promise<SyncConflictDto[]> {
    const rows = await openConflicts(this.adb());
    return rows.map((c) => ({
      id: c.id, tbl: c.tbl, remoteId: c.remoteId, localId: c.localId, reason: c.reason, at: c.at,
      fields: c.fields.length ? c.fields : differingFields(c.localRow, null),
      label: labelOf(c.tbl, c.localRow as Record<string, unknown> | null),
    }));
  }

  async notices(): Promise<SyncNoticeDto[]> {
    const rows = await openNotices(this.adb());
    const db = this.adb();
    const out: SyncNoticeDto[] = [];
    for (const n of rows) {
      const row = n.localId ? await db.get<Record<string, unknown>>(`SELECT * FROM "${n.tbl}" WHERE id = ?`, n.localId) : undefined;
      out.push({ id: n.id, tbl: n.tbl, remoteId: n.remoteId, localId: n.localId, at: n.at, label: labelOf(n.tbl, row ?? null) });
    }
    return out;
  }

  async resolveConflict(id: number, choice: 'local' | 'remote' | 'dropped'): Promise<{ resolved: true }> {
    await resolveConflict(this.adb(), id, choice);
    return { resolved: true };
  }

  async resolveNotice(id: number, choice: 'deleted-here' | 'kept'): Promise<{ resolved: true }> {
    await resolveNotice(this.adb(), id, choice);
    return { resolved: true };
  }
}
