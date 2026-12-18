/**
 * The single source of truth for whether the customer must act on the
 * Google session. A warning is allowed only when there is no usable
 * session AND sync is not already proceeding with the peer. Transient
 * token/session failures while linked, verified/bootstrapping/verifying,
 * reconciling, or the peer is online recover automatically and are never
 * displayed as a re-login warning.
 */
export interface SessionSnapshot {
  signedIn: boolean;
  bootstrapState?: string | null;
  peerOnline?: boolean | null;
  reconciling?: boolean;
  problemMessage?: string | null;
}
export const syncProceeding = (s: SessionSnapshot): boolean =>
  s.peerOnline === true || s.reconciling === true
  || (s.signedIn && ['verified', 'bootstrapping', 'verifying'].includes(s.bootstrapState ?? ''));
export const sessionActionNeeded = (s: SessionSnapshot): boolean =>
  !s.signedIn && !syncProceeding(s);
export const isSessionProblem = (message: string | null | undefined): boolean =>
  !!message && /تسجيل الدخول|ربط حساب|انتهت جلسة|إعادة الربط|يلزم إعادة/.test(message);
export const visibleSessionProblem = <T extends { message: string }>(problem: T | null, s: SessionSnapshot): T | null =>
  problem && isSessionProblem(problem.message) && !sessionActionNeeded(s) ? null : problem;
