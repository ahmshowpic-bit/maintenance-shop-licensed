/**
 * The single source of truth for whether the customer must act on the
 * Google session. Three different facts must never be conflated:
 *  - the stored Google grant (Drive backup linked / device paired),
 *  - the live Firebase sync session (a short-lived token), and
 *  - a genuinely dead grant (invalid_grant / dead-session error).
 * A warning is allowed only for the third, or when there is no grant at
 * all. A stored grant whose token is merely refreshing — offline, peer
 * offline, restart, transient 401/403 — recovers by itself through the
 * supervisor and is never displayed as a re-login warning.
 */
export interface SessionSnapshot {
  signedIn: boolean;
  bootstrapState?: string | null;
  peerOnline?: boolean | null;
  reconciling?: boolean;
  problemMessage?: string | null;
  /** A stored Google grant exists (Drive linked / paired device): the session can restore itself. */
  grantLinked?: boolean;
  /** The grant itself is dead (invalid_grant / dead-session): only re-linking fixes it. */
  needsReauth?: boolean;
  /** When the dead-grant evidence was recorded; a later token renewal/exchange beats it. */
  needsReauthAt?: string | null;
  /** Why it was recorded (invalid_grant / dead-session), never a transient 401/403. */
  needsReauthEvidence?: string | null;
  /** Last successful Google/Firebase token renewal: the session truth, not peer activity. */
  tokenRenewedAt?: string | null;
  /** The owner himself disconnected: restore stays off until he links again. */
  explicitlyDisconnected?: boolean;
  /** Last successful exchange / peer activity: proof sync is working, so a stale reauth flag must not warn. */
  lastExchangeAt?: string | null;
  peerLastSeenAt?: string | null;
  nowMs?: number;
}
const atMs = (v: string | null | undefined): number => { const at = v ? Date.parse(v) : NaN; return Number.isFinite(at) ? at : NaN; };
/** Renewal/exchange after the recorded dead-grant evidence proves the flag stale. Peer activity alone never does. */
export const reauthEvidenceStale = (s: SessionSnapshot): boolean => {
  if (s.needsReauth !== true) return false;
  const flagged = atMs(s.needsReauthAt);
  const proofs = [atMs(s.tokenRenewedAt), atMs(s.lastExchangeAt)].filter(Number.isFinite); const proof = proofs.length ? Math.max(...proofs) : NaN;
  if (!Number.isFinite(proof)) return false;
  if (Number.isFinite(flagged)) return proof >= flagged;
  const now = s.nowMs ?? Date.now(); return now - proof >= -60_000 && now - proof <= 30 * 60_000; // legacy flag without evidence time
};
const recentProof = (s: SessionSnapshot): boolean => reauthEvidenceStale(s);
export const syncProceeding = (s: SessionSnapshot): boolean =>
  recentProof(s) || s.peerOnline === true || s.reconciling === true
  || (s.signedIn && ['verified', 'bootstrapping', 'verifying'].includes(s.bootstrapState ?? ''))
  || (s.grantLinked === true && (s.needsReauth !== true || reauthEvidenceStale(s)) && s.explicitlyDisconnected !== true);
export const sessionActionNeeded = (s: SessionSnapshot): boolean => {
  if (s.signedIn) return false;
  // Linked + verified is itself proof the pairing works: a stale Drive-grant
  // flag must never sit beside «المزامنة تعمل», whatever the activity clock says.
  // A verified/bootstrapping pairing speaks as this installation's device
  // identity, so sync proceeds even if the stored Google grant cannot be
  // read or its refresh died (invalid_grant). That dead grant is a Drive /
  // new-pairing problem, never a sync re-link warning while totals match.
  if (s.explicitlyDisconnected !== true
    && (['verified', 'bootstrapping', 'verifying'].includes(s.bootstrapState ?? '')
      || (s.grantLinked === true && (s.peerOnline === true || s.reconciling === true)))) return false;
  if (recentProof(s)) return false; // working sync beats a stale persisted flag; supervisor clears it
  if (s.needsReauth === true && !reauthEvidenceStale(s)) return true; // genuine, current expiry: one clear re-link action
  return !syncProceeding(s);
};
export const isSessionProblem = (message: string | null | undefined): boolean =>
  !!message && /تسجيل الدخول|ربط حساب|انتهت جلسة|إعادة الربط|يلزم إعادة/.test(message);
export const visibleSessionProblem = <T extends { message: string }>(problem: T | null, s: SessionSnapshot): T | null =>
  problem && isSessionProblem(problem.message) && !sessionActionNeeded(s) ? null : problem;

/** Drive grant truth, separate from sync truth. Working sync (device-identity
 * exchange) never proves the Drive grant alive: only a successful Drive token
 * renewal after any dead-grant evidence may say «متصل/مربوط». */
export interface DriveGrantSnapshot {
  state?: string | null;
  grantLinked?: boolean;
  needsReauth?: boolean;
  needsReauthAt?: string | null;
  tokenRenewedAt?: string | null;
  /** Deliberately ignored: sync working is not Drive evidence. */
  syncWorking?: boolean;
}
export type DriveGrantState = 'connected' | 'needs_reauth' | 'connecting' | 'disconnected';
export const driveGrantState = (s: DriveGrantSnapshot): DriveGrantState => {
  if (s.state === 'connecting') return 'connecting';
  const renewed = atMs(s.tokenRenewedAt);
  const flagged = atMs(s.needsReauthAt);
  const tokenOk = Number.isFinite(renewed) && (s.needsReauth !== true || (Number.isFinite(flagged) && renewed >= flagged));
  if (tokenOk && (s.state === 'connected' || s.state === 'needs_reauth' || s.grantLinked === true)) return 'connected';
  if (s.state === 'needs_reauth' || s.needsReauth === true || s.state === 'connected' || s.grantLinked === true) return 'needs_reauth';
  return 'disconnected';
};

/**
 * The ONE state the sync card may show, computed from facts instead of assembled by the UI.
 *
 * He read «جارٍ المزامنة» for half an hour while no exchange was happening: the card was rendering a bootstrap detail
 * and a `reconciling` flag as if they were progress, and the one message that explained the stall was suppressed by the
 * pairing guard. So the state is decided here, from what actually happened last, and it is the only thing the card says:
 *  - working: the last attempt succeeded (and nothing failed since) - the card shows when.
 *  - trying:  an attempt is in flight right now, and nothing else.
 *  - stalled: the newest thing that happened was a failure, or the grant is dead - the card says why and what to do.
 *  - idle:    nothing has been attempted yet - the card says so instead of pretending.
 */
export type SyncTruthState = 'working' | 'trying' | 'stalled' | 'idle';
export interface SyncTruthFacts {
  /** an exchange attempt is genuinely in flight at this moment */
  attempting?: boolean;
  /** the last attempt that FINISHED, and whether it worked */
  lastSuccessAt?: string | null;
  lastAttemptAt?: string | null;
  /** the failure that is still the newest thing that happened, in his words */
  lastFailure?: { at: string; message: string } | null;
  signedIn?: boolean;
  grantLinked?: boolean;
  needsReauth?: boolean;
}
export interface SyncTruth { state: SyncTruthState; tone: 'ok' | 'warn' | 'muted'; title: string; text: string; at: string | null }
const truthAt = (v: string | null | undefined): number => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : NaN; };
export const syncTruth = (f: SyncTruthFacts): SyncTruth => {
  const success = truthAt(f.lastSuccessAt);
  const failure = f.lastFailure ? truthAt(f.lastFailure.at) : NaN;
  const failedSinceSuccess = Number.isFinite(failure) && (!Number.isFinite(success) || failure >= success);
  // 1. A dead grant is the one thing he can fix himself, and it beats everything else.
  if (f.needsReauth === true) return { state: 'stalled', tone: 'warn', title: 'المزامنة متوقفة', text: 'انتهت جلسة حساب Google. أعد ربط الحساب من بطاقة المزامنة.', at: f.lastAttemptAt ?? null };
  // 2. An attempt that is really running: the only time the card may say it is trying.
  if (f.attempting === true) return { state: 'trying', tone: 'muted', title: 'جارٍ المحاولة الآن…', text: '', at: f.lastAttemptAt ?? null };
  // 3. The newest thing that happened was a failure.
  if (failedSinceSuccess) return { state: 'stalled', tone: 'warn', title: 'المزامنة متوقفة', text: `${f.lastFailure!.message} ستُعاد المحاولة تلقائيًا.`, at: f.lastFailure!.at };
  // 4. A successful attempt and nothing after it.
  if (Number.isFinite(success)) return { state: 'working', tone: 'ok', title: 'متصل ويعمل', text: '', at: f.lastSuccessAt ?? null };
  // 5. Nothing has been attempted yet: say that, never «جارٍ».
  if (f.signedIn === false && f.grantLinked !== true) return { state: 'idle', tone: 'warn', title: 'لم تبدأ المزامنة', text: 'اربط حساب Google من بطاقة المزامنة.', at: null };
  return { state: 'idle', tone: 'muted', title: 'لم تبدأ المزامنة بعد', text: 'ستبدأ من نفسها عند أول تغيير.', at: null };
};
