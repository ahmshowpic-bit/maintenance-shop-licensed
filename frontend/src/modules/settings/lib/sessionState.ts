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
  /** The owner himself disconnected: restore stays off until he links again. */
  explicitlyDisconnected?: boolean;
}
export const syncProceeding = (s: SessionSnapshot): boolean =>
  s.peerOnline === true || s.reconciling === true
  || (s.signedIn && ['verified', 'bootstrapping', 'verifying'].includes(s.bootstrapState ?? ''))
  || (s.grantLinked === true && s.needsReauth !== true && s.explicitlyDisconnected !== true);
export const sessionActionNeeded = (s: SessionSnapshot): boolean => {
  if (s.signedIn) return false;
  if (s.needsReauth === true) return true; // genuine expiry: one clear re-link action
  return !syncProceeding(s);
};
export const isSessionProblem = (message: string | null | undefined): boolean =>
  !!message && /تسجيل الدخول|ربط حساب|انتهت جلسة|إعادة الربط|يلزم إعادة/.test(message);
export const visibleSessionProblem = <T extends { message: string }>(problem: T | null, s: SessionSnapshot): T | null =>
  problem && isSessionProblem(problem.message) && !sessionActionNeeded(s) ? null : problem;
