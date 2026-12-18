import crypto from 'node:crypto';
import type { RequestHandler } from 'express';
import type { Db } from '../../core/database/connection';
import type { SettingsRepository } from '../../core/database/coreRepositories';
import { AppError } from '../../core/errors';
import { localDateKey, nowIso } from '../../core/utils/dates';
import { matches, seal, type PinService } from './pin.service';

export interface Actor { role: 'manager' | 'technician'; id: number | null; name: string }
export const MANAGER_NAME = 'المدير';
const MANAGER: Actor = { role: 'manager', id: null, name: MANAGER_NAME };

const MAX_FAILS = 5;                 // same rule as the manager PIN: 5 misses pause that person for 30 s
const LOCKOUT_MS = 30_000;
const LAST_LOGIN_KEY = 'last_manager_login_at';
const STUCK_AFTER_DAYS = 3;          // keep equal to the sidebar alerts (frontend/src/modules/notifications/lib/alerts.ts)
const DAY_MS = 86_400_000;

export interface LoginResult {
  token: string; role: Actor['role']; name: string; technicianId: number | null;
  /** Only for the manager: wrong PIN attempts since his previous login (null = none). */
  alert: { count: number; last: string; targets: string[] } | null;
}
export interface TechnicianInfo { id: number; name: string; active: boolean; createdAt: string; opsToday: number; lastActionAt: string | null }
export interface ActivityRow { at: string; actorName: string; action: string; deviceCode: string | null; deviceModel: string | null; customerName: string | null }
/** What one person did today. «غير مسجّل» (unrecorded = true) holds what happened before technicians existed or while the lock was off. */
/** One device a person touched today: its code + model and what they did to it. */
export interface DeviceJob { repairId: number; deviceCode: string; deviceModel: string | null; customerName: string | null; action: 'received' | 'ready' | 'delivered' }
export interface TeamRow { name: string; jobs: DeviceJob[]; received: number; ready: number; delivered: number; collected: number | null; ops: number; unrecorded?: boolean }
export interface ShiftSummary {
  date: string; role: Actor['role']; name: string;
  /** The whole shop today (counts only). */
  devices: { received: number; ready: number; delivered: number };
  /** The current person's own numbers (collected is null for a technician). */
  mine: TeamRow;
  /** Money and the other people's numbers: the manager only (null for a technician). */
  collected: number | null;
  team: TeamRow[] | null;
  logins: Array<{ name: string; at: string }> | null;
}
export interface LockInfo { teaser: boolean; ready: number; late: number }

// ---------- readable labels for the activity log ----------
const AREA: Record<string, string> = { repairs: 'الصيانة', inventory: 'المخزون', customers: 'العملاء', suppliers: 'الموردين', treasury: 'الدرج', settings: 'الإعدادات' };
const THING: Record<string, string> = {
  items: 'صنف', categories: 'تصنيف', payments: 'دفعة', parts: 'قطعة', quick: 'إصلاح سريع', invoices: 'فاتورة', purchases: 'مشتريات', status: 'الحالة',
  pin: 'تثبيت', 'convert-quick': 'تحويل إلى إصلاح كامل', 'shop-capital': 'رأس المال', staff: 'فني',
};
const ACTION_ONLY: Record<string, string> = { adjust: 'تسوية', purchase: 'شراء', deposit: 'إيداع', withdraw: 'سحب', transfer: 'تحويل' };

/** «POST /repairs/12/payments» → «الصيانة · إضافة دفعة». Pure, so it is unit-testable. */
export function describeAction(method: string, path: string): string {
  const parts = path.split('/').filter(Boolean);
  const area = AREA[parts[0] ?? ''] ?? 'النظام';
  const last = [...parts].slice(1).reverse().find((p) => !/^\d+$/.test(p)) ?? '';
  const only = ACTION_ONLY[last];
  if (only) return `${area} · ${only}`;
  const verb = method === 'DELETE' ? 'حذف' : method === 'POST' ? 'إضافة' : 'تعديل';
  const thing = THING[last];
  return thing ? `${area} · ${verb} ${thing}` : `${area} · ${verb}`;
}

// ---------- who may call what ----------
const READ = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Reachable without a session while the lock is ON (the lock screen itself, and the PIN endpoints, which check the PIN). */
export function isOpenPath(method: string, path: string): boolean {
  if (path === '/settings') return method === 'GET';
  return /^\/settings\/auth\/(login|people|guest)$/.test(path) || path === '/settings/lock-info' || /^\/settings\/pin(\/|$)/.test(path);
}
/** Money, reports and settings are the manager's. Everything else (repairs, stock, customers, suppliers) a technician does as usual. */
export function technicianBlocked(method: string, path: string): boolean {
  if (path.startsWith('/reports')) return true;
  if (path.startsWith('/treasury')) return !(READ.has(method) && path === '/treasury/summary');
  if (path.startsWith('/settings')) {
    if (path === '/settings') return method !== 'GET';
    return !(/^\/settings\/auth\//.test(path) || path === '/settings/lock-info' || path === '/settings/shift-summary');
  }
  return false;
}
export type ActionKind = 'received' | 'ready' | 'delivered' | 'quick' | 'payment';
/** What a saved request meant for the shift summary (null = any other change). Pure, so it is unit-testable. */
export function classify(method: string, path: string, body: unknown): { kind: ActionKind | null; amount: number | null } {
  const b = (body && typeof body === 'object' ? body : {}) as { status?: unknown; amount?: unknown };
  if (method === 'POST' && path === '/repairs/quick') return { kind: 'quick', amount: null };
  if (method === 'POST' && path === '/repairs') return { kind: 'received', amount: null };
  if (method === 'PATCH' && /^\/repairs\/\d+\/status$/.test(path)) return { kind: b.status === 'ready' ? 'ready' : b.status === 'delivered' ? 'delivered' : null, amount: null };
  if (method === 'POST' && /^\/repairs\/\d+\/payments$/.test(path)) return { kind: 'payment', amount: Number.isInteger(b.amount) ? (b.amount as number) : null };
  return { kind: null, amount: null };
}
/** Shop work = repairs, stock, customers, suppliers, treasury (settings and staff changes are not «work»). */
export const isShopWork = (path: string): boolean => /^\/(repairs|inventory|customers|suppliers|treasury)(\/|$)/.test(path);
const isTracked = (path: string): boolean => !path.startsWith('/settings/auth') && !path.startsWith('/settings/pin');

interface RecentRow { actor_id: number | null; actor_name: string; at: string; path: string; kind: ActionKind | null; amount: number | null; repair_id: number | null }
interface TechRow { id: number; name: string; pin_hash: string; active: number; created_at: string }

/**
 * Who is using the program: the manager (his PIN) or a technician (his own PIN). A successful login gives a random session
 * token that lives in memory only; the screen sends it with every request, and this guard (1) refuses everything while the
 * lock is on and there is no session, (2) keeps technicians out of money, reports and settings on the SERVER, (3) logs every
 * saved change with the person's name. While the lock is OFF everyone is the manager and nothing is logged (single-user shop).
 */
export class StaffService {
  private readonly sessions = new Map<string, Actor>();
  private readonly tries = new Map<number, { fails: number; until: number }>();

  constructor(private readonly db: Db, private readonly settings: SettingsRepository, private readonly pin: PinService) {}

  // ---------- the guard ----------
  readonly guard: RequestHandler = (req, res, next) => {
    try {
      const full = (req.baseUrl + req.path).replace(/^\/api(?=\/|$)/, '').replace(/\/+$/, '') || '/';
      const method = req.method.toUpperCase();
      const token = req.header('x-actor') ?? '';
      const session = token ? this.sessions.get(token) : undefined;
      let actor: Actor | undefined = session;
      if (!this.pin.enabled) actor = session ?? MANAGER;
      else if (!actor && !isOpenPath(method, full)) throw new AppError('UNAUTHORIZED', 'انتهت الجلسة. أدخل الرمز لفتح البرنامج.', 401, { reason: 'session' });
      if (actor?.role === 'technician' && technicianBlocked(method, full)) throw new AppError('UNAUTHORIZED', 'هذا الإجراء للمدير فقط', 403);
      res.locals.actor = actor;
      if (actor && this.pin.enabled && !READ.has(method) && isTracked(full)) {
        const who = actor; const body: unknown = req.body;
        // a device that is being created has no id in the URL: take it from the response
        let createdId: number | null = null;
        if (method === 'POST' && (full === '/repairs' || full === '/repairs/quick')) {
          const json = res.json.bind(res) as (b: unknown) => typeof res;
          res.json = ((b: unknown) => { const id = (b as { data?: { id?: unknown } } | null)?.data?.id; if (typeof id === 'number') createdId = id; return json(b); }) as typeof res.json;
        }
        res.once('finish', () => { if (res.statusCode < 400) this.record(who, method, full, body, createdId); });
      }
      next();
    } catch (e) { next(e); }
  };

  // ---------- login / logout ----------
  people(): { technicians: Array<{ id: number; name: string }> } {
    const rows = this.db.prepare('SELECT id, name FROM technicians WHERE active = 1 ORDER BY name').all() as Array<{ id: number; name: string }>;
    return { technicians: rows };
  }

  login(who: 'manager' | number, pin: string): LoginResult {
    let actor: Actor;
    if (who === 'manager') {
      actor = MANAGER;
      try { this.pin.verify(pin); } catch (e) { this.noteFailure(e, actor.name); throw e; }
    } else {
      const row = this.tech(who);
      if (!row || !row.active) throw new AppError('NOT_FOUND', 'هذا الفني غير موجود أو موقوف', 404);
      actor = { role: 'technician', id: row.id, name: row.name };
      this.checkTechnicianPin(row, pin);
    }
    const token = crypto.randomBytes(24).toString('hex');
    this.sessions.set(token, actor);
    this.event('login', actor.name);
    this.prune();
    return { token, role: actor.role, name: actor.name, technicianId: actor.id, alert: who === 'manager' ? this.takeAlert() : null };
  }

  /** «دخول كفني» without a PIN: only while NO technician is registered (once there are technicians, everyone uses their own PIN). */
  guest(): LoginResult {
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM technicians WHERE active = 1').get() as { n: number }).n;
    if (n > 0) throw new AppError('UNAUTHORIZED', 'الدخول بدون رمز غير متاح. اختر اسمك واكتب رمزك', 403);
    const actor: Actor = { role: 'technician', id: null, name: 'فني' };
    const token = crypto.randomBytes(24).toString('hex');
    this.sessions.set(token, actor);
    this.event('login', actor.name);
    return { token, role: actor.role, name: actor.name, technicianId: null, alert: null };
  }

  logout(token: string | undefined): void { if (token) this.sessions.delete(token); }
  clearSessions(): void { this.sessions.clear(); }

  private checkTechnicianPin(row: TechRow, pin: string): void {
    const t = this.tries.get(row.id) ?? { fails: 0, until: 0 };
    const wait = t.until - Date.now();
    if (wait > 0) {
      this.event('locked', row.name);
      throw new AppError('UNAUTHORIZED', `محاولات كثيرة خاطئة. انتظر ${Math.ceil(wait / 1000)} ثانية ثم حاول مرة أخرى`, 429);
    }
    if (!matches(pin, row.pin_hash)) {
      t.fails += 1;
      if (t.fails >= MAX_FAILS) { t.fails = 0; t.until = Date.now() + LOCKOUT_MS; }
      this.tries.set(row.id, t);
      this.event('bad_pin', row.name);
      throw new AppError('UNAUTHORIZED', 'الرمز غير صحيح', 401);
    }
    this.tries.delete(row.id);
  }

  private noteFailure(e: unknown, name: string): void {
    if (e instanceof AppError) this.event(e.status === 429 ? 'locked' : 'bad_pin', name);
  }

  /** Wrong PIN attempts since the manager's previous login, so he sees them once when he comes back. */
  private takeAlert(): LoginResult['alert'] {
    const since = this.settings.get(LAST_LOGIN_KEY) ?? '';
    this.settings.set(LAST_LOGIN_KEY, nowIso());
    const rows = this.db.prepare(`SELECT at, actor_name FROM security_events WHERE kind IN ('bad_pin','locked') AND at > ? ORDER BY at DESC`).all(since) as Array<{ at: string; actor_name: string }>;
    if (rows.length === 0) return null;
    return { count: rows.length, last: rows[0]!.at, targets: [...new Set(rows.map((r) => r.actor_name))] };
  }

  // ---------- technicians (the manager manages them) ----------
  private tech(id: number): TechRow | undefined {
    return this.db.prepare('SELECT id, name, pin_hash, active, created_at FROM technicians WHERE id = ?').get(id) as TechRow | undefined;
  }

  list(): TechnicianInfo[] {
    const rows = this.db.prepare('SELECT id, name, pin_hash, active, created_at FROM technicians ORDER BY active DESC, name').all() as TechRow[];
    const today = localDateKey(nowIso());
    const recent = this.recent();
    const lastRows = this.db.prepare('SELECT actor_id, MAX(at) AS at FROM activity_log WHERE actor_id IS NOT NULL GROUP BY actor_id').all() as Array<{ actor_id: number; at: string }>;
    const last = new Map<number, string>(lastRows.map((r): [number, string] => [r.actor_id, r.at]));
    return rows.map((r) => ({
      id: r.id, name: r.name, active: r.active === 1, createdAt: r.created_at,
      opsToday: recent.filter((a) => a.actor_id === r.id && isShopWork(a.path) && localDateKey(a.at) === today).length,
      lastActionAt: last.get(r.id) ?? null,
    }));
  }

  create(name: string, pin: string): TechnicianInfo {
    const clean = name.trim();
    if (clean === MANAGER_NAME) throw new AppError('CONFLICT', 'هذا الاسم محجوز للمدير', 409);
    let id: number;
    try { id = Number(this.db.prepare('INSERT INTO technicians (name, pin_hash) VALUES (?, ?)').run(clean, seal(pin)).lastInsertRowid); }
    catch (e) { throw this.nameTaken(e); }
    return this.list().find((t) => t.id === id)!;
  }

  update(id: number, patch: { name?: string | undefined; pin?: string | undefined; active?: boolean | undefined }): TechnicianInfo {
    const row = this.tech(id);
    if (!row) throw new AppError('NOT_FOUND', 'الفني غير موجود', 404);
    const sets: string[] = []; const vals: Array<string | number> = [];
    if (patch.name !== undefined) {
      if (patch.name.trim() === MANAGER_NAME) throw new AppError('CONFLICT', 'هذا الاسم محجوز للمدير', 409);
      sets.push('name = ?'); vals.push(patch.name.trim());
    }
    if (patch.pin !== undefined) { sets.push('pin_hash = ?'); vals.push(seal(patch.pin)); }
    if (patch.active !== undefined) { sets.push('active = ?'); vals.push(patch.active ? 1 : 0); }
    if (sets.length === 0) throw new AppError('VALIDATION_ERROR', 'لا توجد حقول للتعديل', 422);
    try { this.db.prepare(`UPDATE technicians SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, nowIso(), id); }
    catch (e) { throw this.nameTaken(e); }
    if (patch.active === false || patch.pin !== undefined) {
      for (const [tok, a] of this.sessions) if (a.id === id) this.sessions.delete(tok);       // switched off / new PIN: his open sessions end now
      this.tries.delete(id);
    }
    return this.list().find((t) => t.id === id)!;
  }

  private nameTaken(e: unknown): AppError {
    return e instanceof Error && e.message.includes('UNIQUE') ? new AppError('CONFLICT', 'يوجد فني بنفس الاسم', 409) : new AppError('INTERNAL_ERROR', 'تعذّر حفظ الفني', 500);
  }

  // ---------- activity log ----------
  record(actor: Actor, method: string, path: string, body?: unknown, createdRepairId: number | null = null): void {
    try {
      const { kind, amount } = classify(method, path, body);
      const fromPath = /^\/repairs\/(\d+)(?:\/|$)/.exec(path);
      const repairId = createdRepairId ?? (fromPath ? Number(fromPath[1]) : null);
      this.db.prepare('INSERT INTO activity_log (at, actor_id, actor_name, action, method, path, kind, amount, repair_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(nowIso(), actor.id, actor.name, describeAction(method, path), method, path, kind, amount, repairId);
    } catch { /* the log must never break a save */ }
  }

  activity(opts: { actor?: string | undefined; limit: number }): ActivityRow[] {
    const cols = 'at, actor_name, action, path, kind, repair_id';
    const rows = (opts.actor
      ? this.db.prepare(`SELECT ${cols} FROM activity_log WHERE actor_name = ? ORDER BY id DESC LIMIT ?`).all(opts.actor, opts.limit)
      : this.db.prepare(`SELECT ${cols} FROM activity_log ORDER BY id DESC LIMIT ?`).all(opts.limit)) as Array<{ at: string; actor_name: string; action: string; path: string; kind: ActionKind | null; repair_id: number | null }>;
    // the device behind each row: the saved id, or (older rows) the id inside the path «/repairs/12/status»
    const idOf = (r: { path: string; repair_id: number | null }): number | null => r.repair_id ?? (/^\/repairs\/(\d+)(?:\/|$)/.exec(r.path)?.[1] ? Number(/^\/repairs\/(\d+)(?:\/|$)/.exec(r.path)![1]) : null);
    const ids = [...new Set(rows.map(idOf).filter((x): x is number => x !== null))];
    const info = new Map<number, { code: string; model: string | null; customer: string | null }>();
    if (ids.length > 0) {
      const found = this.db.prepare(`SELECT r.id, r.device_code, r.device_model, c.name AS customer_name FROM repairs r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.id IN (${ids.map(() => '?').join(',')})`).all(...ids) as Array<{ id: number; device_code: string; device_model: string | null; customer_name: string | null }>;
      for (const f of found) info.set(f.id, { code: f.device_code, model: f.device_model, customer: f.customer_name });
    }
    const KIND_ACTION: Partial<Record<ActionKind, string>> = { received: 'الصيانة · استلام جهاز', quick: 'الصيانة · إصلاح سريع (استلام وتسليم)', ready: 'الصيانة · أصلح الجهاز (جاهز)', delivered: 'الصيانة · سلّم الجهاز' };
    return rows.map((r) => {
      const id = idOf(r); const d = id === null ? undefined : info.get(id);
      return { at: r.at, actorName: r.actor_name, action: (r.kind && KIND_ACTION[r.kind]) || r.action, deviceCode: d?.code ?? null, deviceModel: d?.model ?? null, customerName: d?.customer ?? null };
    });
  }

  /** Rows of the last 2 days: enough to answer every «today» question in the Cairo calendar. */
  private recent(): RecentRow[] {
    return this.db.prepare('SELECT actor_id, actor_name, at, path, kind, amount, repair_id FROM activity_log WHERE at >= ?').all(new Date(Date.now() - 2 * DAY_MS).toISOString()) as RecentRow[];
  }

  // ---------- lock screen teaser + end-of-shift summary ----------
  lockInfo(): LockInfo {
    if ((this.settings.get('lock_teaser') ?? '1') === '0') return { teaser: false, ready: 0, late: 0 };     // counts only, never money
    const rows = this.db.prepare(`SELECT status, received_at FROM repairs WHERE deleted_at IS NULL AND status IN ('in_repair','ready')`).all() as Array<{ status: string; received_at: string }>;
    const now = Date.now();
    return {
      teaser: true,
      ready: rows.filter((r) => r.status === 'ready').length,
      late: rows.filter((r) => r.status === 'in_repair' && (now - Date.parse(r.received_at)) / DAY_MS >= STUCK_AFTER_DAYS).length,
    };
  }

  shiftSummary(actor: Actor): ShiftSummary {
    const today = localDateKey(nowIso());
    const since = new Date(Date.now() - 2 * DAY_MS).toISOString();
    const isToday = (iso: string | null): boolean => !!iso && localDateKey(iso) === today;
    const manager = actor.role === 'manager';

    // what each person did today, from the activity log
    const rows = new Map<string, TeamRow>();
    const rowOf = (name: string): TeamRow => {
      let r = rows.get(name);
      if (!r) { r = { name, jobs: [], received: 0, ready: 0, delivered: 0, collected: 0, ops: 0 }; rows.set(name, r); }
      return r;
    };
    const todays = this.recent().filter((x) => isToday(x.at));
    const ids = [...new Set(todays.filter((a) => a.repair_id !== null && (a.kind === 'received' || a.kind === 'quick' || a.kind === 'ready' || a.kind === 'delivered')).map((a) => a.repair_id as number))];
    const info = new Map<number, { deviceCode: string; deviceModel: string | null; customerName: string | null }>();
    if (ids.length > 0) {
      const found = this.db.prepare(`SELECT r.id, r.device_code, r.device_model, c.name AS customer_name FROM repairs r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.id IN (${ids.map(() => '?').join(',')})`).all(...ids) as Array<{ id: number; device_code: string; device_model: string | null; customer_name: string | null }>;
      for (const f of found) info.set(f.id, { deviceCode: f.device_code, deviceModel: f.device_model, customerName: f.customer_name });
    }
    const addJob = (r: TeamRow, a: RecentRow, action: DeviceJob['action']): void => {
      const d = a.repair_id === null ? undefined : info.get(a.repair_id);
      if (d && a.repair_id !== null) r.jobs.push({ repairId: a.repair_id, ...d, action });
    };
    for (const a of todays) {
      const r = rowOf(a.actor_name);
      if (isShopWork(a.path)) r.ops += 1;
      if (a.kind === 'received') { r.received += 1; addJob(r, a, 'received'); }
      else if (a.kind === 'quick') { r.received += 1; r.delivered += 1; addJob(r, a, 'received'); addJob(r, a, 'delivered'); }
      else if (a.kind === 'ready') { r.ready += 1; addJob(r, a, 'ready'); }
      else if (a.kind === 'delivered') { r.delivered += 1; addJob(r, a, 'delivered'); }
      else if (a.kind === 'payment') r.collected = (r.collected ?? 0) + (a.amount ?? 0);
    }

    // what happened in the whole shop today, from the shop's own tables
    const repairs = this.db.prepare('SELECT received_at, delivered_at FROM repairs WHERE deleted_at IS NULL AND (received_at >= ? OR delivered_at >= ?)').all(since, since) as Array<{ received_at: string; delivered_at: string | null }>;
    const readyRows = this.db.prepare(`SELECT changed_at FROM repair_status_history WHERE to_status = 'ready' AND changed_at >= ?`).all(since) as Array<{ changed_at: string }>;
    const total = {
      received: repairs.filter((r) => isToday(r.received_at)).length,
      ready: readyRows.filter((r) => isToday(r.changed_at)).length,
      delivered: repairs.filter((r) => isToday(r.delivered_at)).length,
    };
    const empty: TeamRow = { name: actor.name, jobs: [], received: 0, ready: 0, delivered: 0, collected: 0, ops: 0 };
    const mine: TeamRow = { ...(rows.get(actor.name) ?? empty), collected: manager ? (rows.get(actor.name)?.collected ?? 0) : null };

    let collected: number | null = null; let team: TeamRow[] | null = null; let logins: ShiftSummary['logins'] = null;
    if (manager) {
      const pays = this.db.prepare('SELECT amount, paid_at FROM repair_payments WHERE deleted_at IS NULL AND paid_at >= ?').all(since) as Array<{ amount: number; paid_at: string }>;
      collected = pays.filter((p) => isToday(p.paid_at)).reduce((sum, p) => sum + p.amount, 0);
      team = [...rows.values()];
      const sum = (k: 'received' | 'ready' | 'delivered' | 'collected'): number => team!.reduce((n, r) => n + (r[k] ?? 0), 0);
      // whatever the log cannot attribute (before technicians existed, lock off, re-opened devices) is shown, never hidden
      const rest: TeamRow = {
        name: 'غير مسجّل', unrecorded: true, ops: 0, jobs: [],
        received: Math.max(0, total.received - sum('received')), ready: Math.max(0, total.ready - sum('ready')),
        delivered: Math.max(0, total.delivered - sum('delivered')), collected: Math.max(0, collected - sum('collected')),
      };
      team.sort((a, b) => (b.received + b.ready + b.delivered) - (a.received + a.ready + a.delivered) || b.ops - a.ops);
      if (rest.received + rest.ready + rest.delivered + (rest.collected ?? 0) > 0) team.push(rest);
      const ev = this.db.prepare(`SELECT actor_name, at FROM security_events WHERE kind = 'login' AND at >= ? ORDER BY at`).all(since) as Array<{ actor_name: string; at: string }>;
      logins = ev.filter((e) => isToday(e.at)).map((e) => ({ name: e.actor_name, at: e.at }));
    }
    return { date: today, role: actor.role, name: actor.name, devices: total, mine, collected, team, logins };
  }

  // ---------- internals ----------
  private event(kind: 'login' | 'bad_pin' | 'locked', name: string): void {
    try { this.db.prepare('INSERT INTO security_events (at, kind, actor_name) VALUES (?, ?, ?)').run(nowIso(), kind, name); } catch { /* never blocks a login */ }
  }
  /** Old rows go: 90 days of security events, 180 days of activity. */
  private prune(): void {
    try {
      this.db.prepare('DELETE FROM security_events WHERE at < ?').run(new Date(Date.now() - 90 * DAY_MS).toISOString());
      this.db.prepare('DELETE FROM activity_log WHERE at < ?').run(new Date(Date.now() - 180 * DAY_MS).toISOString());
    } catch { /* housekeeping only */ }
  }
}
