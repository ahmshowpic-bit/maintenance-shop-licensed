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
import { loadFirestoreConfig, type FirestoreConfig } from '../../core/sync/firestoreConfig';
import { createFirestoreClient, type FirestoreClient } from '../../core/sync/firestoreClient';
import { listenQueue, type QueueListener } from '../../core/sync/firestoreListen';
import { failureDetail, failureText } from '../../core/sync/failureText';
import { tableCounts, type ComparePayload } from '../../core/sync/compare';
import { pruneQueue } from '../../core/sync/prune';
import { firestoreExchange } from '../../core/sync/firestore';
import { pruneRecent, recentChanges, type RecentChange } from '../../core/sync/recent';
import { detectDuplicates, openDuplicates, type DuplicatePair } from '../../core/sync/duplicates';
import {
  differingFields, dismissSuspect, droppedCount, markReportsSeen, openConflictCount, openConflicts, openDropped, openNoticeCount, openNotices, openReportCount, openReports,
  openSuspects, resolveConflict, resolveNotice, restoreDropped, suspectCount, type ConflictField, type DroppedPayment, waitingCount } from '../../core/sync/conflicts';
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
/** What the exchange at start actually did. Kept in memory: the program runs it once per opening, so this is that run. */
export interface SyncLastRun { at: string; sent: number; received: number; updated: number; questions: number; pending: number }
/** Why the last attempt did not happen or did not finish: `skipped` = it never started (no readable Google link). */
export interface SyncProblem {
  at: string; kind: 'skipped' | 'error';
  /** what the card shows: Arabic, and only ever his words */
  message: string;
  /** the raw library text, for a log line. Never rendered. */
  detail?: string;
}
export interface SyncStatus {
  pending: number; conflicts: number; notices: number; dropped: number;
  /** rows held here because the row they point at has not arrived: they apply by themselves, nothing to answer */
  waiting?: number;
  /** the feed that makes sync instant: state, how many documents it delivered, and the reason it is dead. Null when off. */
  listener: { state: 'attaching' | 'live' | 'error'; delivered: number; lastAt: string | null; reason: string | null } | null;
  /** why there is no listener: no config, no signed-in session, or the SDK refused */
  listenerWhy: 'no-config' | 'no-session' | 'sdk' | null;
  listenerError: string | null;
  /** null until an exchange finishes in this session */
  last: SyncLastRun | null;
  /** null when the last attempt was fine; set when it was skipped or failed, so the card says it instead of staying silent */
  problem: SyncProblem | null;
}
export interface SyncConflictDto {
  id: number; tbl: string; remoteId: number; localId: number; reason: 'changed-here' | 'missing-reference' | 'rejected'; at: string;
  /** for a refused row: the sentence he reads, and which device it came from */
  detail: string | null; peer: string | null;
  fields: ConflictField[];
  /** the row in his words: «جهاز في الإصلاح: MB-0001», «عميل: محمد» */
  label: string;
}
export interface SyncNoticeDto { id: number; tbl: string; remoteId: number; localId: number | null; at: string; label: string }
/** A payment the exchange did not count twice. Shown next to the questions; one action puts it back. */
export interface SyncDroppedDto {
  id: number; tbl: string; at: string; amount: number; label: string; note: string | null;
  /** folded = counted once (he can record it again) | suspect = both counted, it might be the same payment */
  kind: 'folded' | 'suspect';
  /** for a suspect note: the two times */
  aAt?: string; bAt?: string;
}

const sum = (m: Record<string, number> | undefined): number => Object.values(m ?? {}).reduce((s, n) => s + n, 0);

/** How the row is named in a question, using the value this device holds. */
const labelOf = (tbl: string, row: Record<string, unknown> | null): string => {
  if (!row) return '';
  const s = (k: string): string => (typeof row[k] === 'string' ? (row[k] as string) : '');
  if (tbl === 'repairs') return displayDeviceCode(s('device_code'), s('code_prefix') || null, Number(row.code_number) || null);
  if (tbl === 'customers' || tbl === 'suppliers' || tbl === 'items' || tbl === 'technicians') return s('name');
  if (tbl === 'device_models') return s('name');
  if (tbl === 'categories') return s('name');
  return '';
};

export class SyncService {
  private running: Promise<SyncRunResult> | null = null;
  /** The queue pushed while the program is open, so a change from the phone lands in seconds. Null on the Drive path. */
  private watch: QueueListener | null = null;
  /** Why the feed is not running, in a word the card turns into his language. Null when it is. */
  private watchWhy: 'no-config' | 'no-session' | 'sdk' | null = null;
  private watchError: string | null = null;
  /** A signed-in queue client from the sign-in screen (the same Google consent). Null until he links the account. */
  private session: FirestoreClient | null = null;
  private sessionToken: string | null = null;

  /** The sign-in screen hands the signed-in queue client here; from then on the exchange uses it instead of a password. */
  setQueueSession(client: FirestoreClient | null, idToken: string | null = null): void {
    this.session = client;
    this.sessionToken = idToken;
    if (!client) { void this.watch?.stop(); this.watch = null; }
  }
  private last: SyncLastRun | null = null;
  private problem: SyncProblem | null = null;
  constructor(private readonly o: {
    db: Db; device: string; peer: string; drive: () => SyncDrivePort | null;
    /** Records a payment exactly as one he types (the ledger and the journal follow it). Null when not wired. */
    addPayment?: (repairId: number, a: { amount: number; note: string | null; paidAt: string }) => Promise<number | null> | number | null;
    /** The Firebase config, when it was injected: the shop account comes with it for the test pair. Null keeps Drive. */
    firebase?: () => FirestoreConfig | null;
    /** The feed's factory, injected so a proof can watch it die and come back. Defaults to the real listener. */
    listen?: (a: Parameters<typeof listenQueue>[0]) => Promise<QueueListener>;
    /** The home screen's own figures, so «مقارنة الجهازين» cannot disagree with the card it sits under. */
    dashboard?: (month?: string) => Promise<{ treasury: { monthProfit: number; capital: number }; stock: { inventoryValue: number }; repairs: { outstanding: number }; suppliers: { outstanding: number } }>;
  }) {}

  private adb(): NodeADb { return new NodeADb(this.o.db); }

  /**
   * Why the feed is not running, worked out from the state itself and not only from a failed attempt: the card asks for it
   * before any exchange has tried to watch, and "not started yet" is not an answer he can act on.
   */
  private whyNoListener(): 'no-config' | 'no-session' | 'sdk' | null {
    if (this.watch?.running()) return null;
    const cfg = this.o.firebase?.() ?? loadFirestoreConfig();
    if (!cfg) return 'no-config';
    if (!this.session) return 'no-session';
    return this.watchWhy;
  }

  async status(): Promise<SyncStatus> {
    const db = this.adb();
    return {
      pending: await pendingCount(db), conflicts: await openConflictCount(db), notices: await openNoticeCount(db),
      waiting: await waitingCount(db),
      dropped: await droppedCount(db) + await suspectCount(db),
      listener: this.watch?.health() ?? null,
      listenerWhy: this.whyNoListener(),
      listenerError: this.watchError,
      last: this.last,
      // A failure that a later exchange has already beaten must never sit on the card: he would read a stale warning
      // over a queue that is empty and a sync that is working.
      problem: this.problem && (!this.last || this.problem.at >= this.last.at) ? this.problem : null,
    };
  }

  /** One exchange. Safe to call on every open: a second run in the same moment joins the first instead of stacking. */
  private autoRun: ReturnType<typeof setInterval> | null = null;
  /** the feed failed: when the next attach attempt is allowed, so a dead listener is rebuilt instead of staying dead */
  private listenerNextAt = 0;
  private listenerRebuilds = 0;

  /**
   * While the program is open the exchange repeats, so his edits leave without a restart and the other device's arrive
   * without one either. This is the same `run()` the launch does — the launch is only the first tick of it. `run()` returns
   * the in-flight promise, so a slow exchange delays the next tick instead of stacking on it, and nothing is published twice.
   *
   * The tick stays fixed on purpose: it is what already recovered on its own three minutes after a drop, so a failure is
   * retried by the next tick rather than by a new mechanism.
   */
  startAutoRun(intervalMs = 5_000): void {
    if (this.autoRun) return;
    this.autoRun = setInterval(() => { void this.run().catch(() => undefined); }, intervalMs);
  }
  stopAutoRun(): void {
    if (this.autoRun) { clearInterval(this.autoRun); this.autoRun = null; }
  }
  autoRunning(): boolean { return this.autoRun !== null; }

  async run(): Promise<SyncRunResult> {
    if (this.running) return this.running;
    this.running = this.exchange()
      .then((r) => {
        this.last = { at: new Date().toISOString(), sent: r.sent, received: r.received, updated: r.updated, questions: r.questions, pending: r.pending };
        this.problem = null;                 // and clears the old warning
        // the duplicate scan runs with the exchange, once, instead of on every read of the list
        void detectDuplicates(this.adb()).catch(() => undefined);
        return r;
      })
      .catch((e: unknown) => {
        // What he reads is Arabic and says what the app will do about it; the library's own words go to the log only.
        this.problem = { at: new Date().toISOString(), kind: 'error', message: failureText(e), detail: failureDetail(e) };
        throw e;
      })
      .finally(() => { this.running = null; });
    return this.running;
  }

  /** The start could not even begin (no readable Google link). Recorded so the card says it: a silent skip is not acceptable. */
  noteSkipped(message: string): void {
    this.problem = { at: new Date().toISOString(), kind: 'skipped', message };
  }

  /**
   * The queue, when the build carries a Firebase config with the shop account. Until then the Drive path runs exactly as it
   * does today: the switch is a config, not a flag in the code, so the same build can be tested both ways.
   */
  private async viaFirestore(): Promise<SyncRunResult | null> {
    const cfg = this.o.firebase?.() ?? loadFirestoreConfig();
    // the queue runs on the Google consent's session, and on nothing else: a build carries no shop account and no password
    const client = this.session;
    if (!client || !cfg) return null;
    return await this.runQueue(client, cfg, this.sessionToken);
  }

  private async runQueue(client: FirestoreClient, cfg: FirestoreConfig, idToken: string | null): Promise<SyncRunResult> {
    const db = this.adb();
    const summary = await firestoreExchange(db, client, this.o.device);
    await pruneRecent(db);
    // History he will never read is not free on his plan: prune on every open, so a long-lived shop stays small.
    void pruneQueue(db).catch(() => undefined);
    // A feed that died is rebuilt instead of staying dead: the card said «المستمع واقف» and only a restart brought it back.
    // Backed off, so a network that stays down does not spin an attach attempt every five seconds.
    if (this.watch && this.watch.health().state === 'error') {
      this.watchError = this.watch.health().reason;
      await this.stopWatch();
      // The first rebuild is immediate: a feed that died with the connection comes back with it. A feed that keeps dying
      // waits 30s between attempts, so a network that stays down does not spin an attach every five seconds.
      this.listenerNextAt = this.listenerRebuilds === 0 ? 0 : Date.now() + 30_000;
      this.listenerRebuilds += 1;
    }
    // A real listener, not a timer: billed only when a document changes, so an idle open program costs nothing.
    if (!this.watch?.running() && Date.now() >= this.listenerNextAt) {
      const peers = (await client.devices()).filter((d) => d !== this.o.device);
      if (!idToken) this.watchWhy = 'no-session';
      else {
        this.watch = await (this.o.listen ?? listenQueue)({ config: cfg, db, device: this.o.device, peers, idToken })
          .catch((e: unknown) => { this.watchWhy = 'sdk'; this.watchError = failureText(e); return null; });
        if (this.watch) { this.watchWhy = null; this.watchError = null; this.listenerRebuilds = 0; }
      }
      // no listener (no signed-in session, or the SDK cannot attach): the run-on-open path carries it, and the card says why
    }
    return await this.queueResult(db, summary);
  }

  /** Stops the listener (program closing). Nothing is lost: the cursor is where it was. */
  stopWatch(): void {
    void this.watch?.stop();
    this.watch = null;
  }

  private async queueResult(db: NodeADb, summary: Awaited<ReturnType<typeof firestoreExchange>>): Promise<SyncRunResult> {
    const applied = summary.applied;
    return {
      sent: summary.sent,
      acknowledged: 0,                       // nothing is acked: the queue keeps the changes
      received: summary.received,
      updated: sum(applied?.updated),
      questions: applied?.conflicts.length ?? 0,
      pending: await pendingCount(db),
      conflicts: await openConflictCount(db),
      notices: await openNoticeCount(db),
      skipped: (applied?.skipped ?? []).map((s) => ({ tbl: s.tbl, remoteId: s.remoteId, why: s.why })),
    };
  }

  private async exchange(): Promise<SyncRunResult> {
    const queued = await this.viaFirestore();
    if (queued) return queued;
    const drive = this.o.drive();
    if (!drive) throw new AppError('CONFLICT', 'الجهاز مش مربوط بحساب Google، اربطه من كارت النسخ الاحتياطي', 409);
    const db = this.adb();
    const store = { put: (n: string, b: string) => drive.put(n, b), get: (n: string) => drive.get(n) };
    const summary = await syncOnce(db, { device: this.o.device, peer: this.o.peer, store });
    await pruneRecent(db);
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

  /**
   * «مقارنة الجهازين»: this device's own numbers, table by table, next to the five figures the home screen shows.
   *
   * He read two different sets of money off his two screens and nothing could say which table was short. The duplicate count
   * is the part that separates «never arrived» from «arrived twice», which need opposite fixes.
   */
  async compare(month?: string): Promise<ComparePayload> {
    const db = this.adb();
    const d = this.o.dashboard ? await this.o.dashboard(month).catch(() => null) : null;
    return {
      device: this.o.device, at: new Date().toISOString(), month: month ?? 'current',
      tables: await tableCounts(db),
      queue: {
        pending: await pendingCount(db), conflicts: await openConflictCount(db), notices: await openNoticeCount(db),
        waiting: await waitingCount(db),
        dropped: await droppedCount(db) + await suspectCount(db),
        rejected: (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sync_conflict WHERE resolved_at IS NULL AND reason = 'rejected'"))?.n ?? 0,
      },
      money: d
        ? { profit: d.treasury.monthProfit, drawer: d.treasury.capital, stockValue: d.stock.inventoryValue, customerRemaining: d.repairs.outstanding, supplierDue: d.suppliers.outstanding }
        : { profit: 0, drawer: 0, stockValue: 0, customerRemaining: 0, supplierDue: 0 },
    };
  }

  /** What moved between the two devices lately, newest first: the answer to "is sync actually working?". */
  /**
   * The same repair entered on both devices. Looked for on every read, because the pair can appear at any exchange, and
   * answered pairs are never raised again.
   */
  /**
   * L9: this used to run the whole scan on every read, and the card polls the list — a shop with twenty thousand repairs paid
   * for a full pass every few seconds. The scan now runs once per exchange (see run()), and this only reads what it found.
   */
  async duplicates(): Promise<DuplicatePair[]> {
    return openDuplicates(this.adb());
  }

  async recent(limit?: number): Promise<RecentChange[]> {
    return recentChanges(this.adb(), limit);
  }

  async conflicts(): Promise<SyncConflictDto[]> {
    const rows = await openConflicts(this.adb());
    return rows.map((c) => ({
      id: c.id, tbl: c.tbl, remoteId: c.remoteId, localId: c.localId, reason: c.reason, at: c.at,
      detail: c.detail, peer: c.peer,
      fields: c.fields.length || c.reason === 'rejected' ? c.fields : differingFields(c.localRow, null),
      // a refused row has no local copy: it is named by the values that arrived
      label: labelOf(c.tbl, (c.localRow ?? c.remoteRow) as Record<string, unknown> | null),
    }));
  }

  /** What the exchange returned rather than applied: a movement that lost, in his words. A line to read, not a question. */
  async reports(): Promise<Array<{ id: number; tbl: string; remoteId: number; peer: string | null; detail: string; at: string }>> {
    return await openReports(this.adb());
  }

  async reportsSeen(): Promise<{ seen: number }> {
    return { seen: await markReportsSeen(this.adb()) };
  }

  async reportCount(): Promise<number> {
    return await openReportCount(this.adb());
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

  /** The payments the exchange recognised as one and did not count twice. */
  async dropped(): Promise<SyncDroppedDto[]> {
    const db = this.adb();
    const rows: DroppedPayment[] = await openDropped(db);
    const out: SyncDroppedDto[] = [];
    for (const d of rows) {
      // the row it belongs to, named the way he knows it («MB-0001», «مورد النور»)
      const parent = d.tbl === 'repair_payments'
        ? await db.get<Record<string, unknown>>('SELECT device_code, code_prefix, code_number FROM repairs WHERE id = ?', Number(d.row.repair_id ?? 0))
        : await db.get<Record<string, unknown>>('SELECT name FROM suppliers WHERE id = ?', Number(d.row.supplier_id ?? 0));
      const label = d.tbl === 'repair_payments'
        ? labelOf('repairs', parent ?? null)
        : labelOf('suppliers', parent ?? null);
      out.push({
        id: d.id, kind: 'folded', tbl: d.tbl, at: d.at, amount: Number(d.row.amount ?? 0), label,
        note: typeof d.row.note === 'string' ? d.row.note : null,
      });
    }
    // two payments that MIGHT be one: information only, both times, nothing changed
    for (const s2 of await openSuspects(db)) {
      const parent = s2.tbl === 'repair_payments'
        ? await db.get<Record<string, unknown>>('SELECT device_code, code_prefix, code_number FROM repairs WHERE id = (SELECT repair_id FROM repair_payments WHERE id = ?)', s2.localId)
        : await db.get<Record<string, unknown>>('SELECT name FROM suppliers WHERE id = (SELECT supplier_id FROM supplier_payments WHERE id = ?)', s2.localId);
      out.push({
        id: s2.id, kind: 'suspect', tbl: s2.tbl, at: s2.at, amount: s2.amount,
        label: labelOf(s2.tbl === 'repair_payments' ? 'repairs' : 'suppliers', parent ?? null),
        note: null, aAt: s2.aAt, bAt: s2.bAt,
      });
    }
    return out;
  }

  /** «دي دفعتين»: the note closes and nothing else happens — no payment touched, no total moved. */
  async dismissSuspect(id: number): Promise<{ dismissed: true }> {
    return await dismissSuspect(this.adb(), id);
  }

  /** «دي كانت دفعة تانية»: recorded again as its own payment, through the same path a typed payment takes. */
  async restoreDropped(id: number): Promise<{ createdId: number }> {
    const add = this.o.addPayment;
    if (!add) throw new AppError('CONFLICT', 'مش متاح على النسخة دي', 409);
    return await restoreDropped(this.adb(), id, async (a) => {
      if (a.tbl !== 'repair_payments') return null;      // a supplier payment goes through its own screen
      const id2 = await add(a.repairId, { amount: a.amount, note: a.note, paidAt: new Date().toISOString() });
      return typeof id2 === 'number' ? id2 : null;
    });
  }

  async resolveNotice(id: number, choice: 'deleted-here' | 'kept'): Promise<{ resolved: true }> {
    await resolveNotice(this.adb(), id, choice);
    return { resolved: true };
  }
}
