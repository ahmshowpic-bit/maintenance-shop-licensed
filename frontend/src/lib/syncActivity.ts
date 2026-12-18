export interface SyncActivityBootstrap {
  state: string;
  detail?: string | null;
  peerOnline?: boolean | null;
  transferPaused?: boolean;
  reconciling?: boolean;
}

export interface SyncActivityStatus {
  pending?: number;
  signedIn?: boolean;
  bootstrap?: SyncActivityBootstrap | null;
}

const WAITING_DETAILS = new Set([
  'awaiting-approval',
  'waiting-manifest',
  'waiting-chunk',
  'retry-requested',
]);

/**
 * An exchange is active only while data is actually moving or being applied.
 * Pairing, a paused transfer, reconciliation waiting for an offline peer, and
 * queued changes with nobody to exchange with are silent waiting states: no
 * green dot, no banner, and no background notification. They resume by
 * themselves when the other device returns.
 */
export function isSyncExchangeActive(status: SyncActivityStatus | null | undefined): boolean {
  const boot = status?.bootstrap;
  if (!boot || status?.signedIn === false || boot.transferPaused) return false;
  if (boot.detail && WAITING_DETAILS.has(boot.detail)) return false;

  if (boot.state === 'verifying') return true;
  if (boot.state === 'bootstrapping') {
    // Chunks already in the cloud can still arrive and a staged batch can
    // still apply while the computer is closed; transferPaused above is the
    // state that genuinely needs it. A reconcile generation waiting for the
    // offline computer is not an active exchange.
    return !(boot.peerOnline === false && (boot.reconciling || boot.detail === 'owing-reconcile'));
  }
  if (boot.reconciling) return boot.peerOnline !== false;
  if (boot.detail === 'waiting-phone-changes') return boot.peerOnline === true;
  return boot.state === 'verified' && (status?.pending ?? 0) > 0 && boot.peerOnline === true;
}

/** The Android foreground-service notification exists only in the background. */
export function shouldShowSyncNotification(
  status: SyncActivityStatus | null | undefined,
  visibilityState: string,
): boolean {
  return visibilityState === 'hidden'
    && status?.signedIn === true
    && isSyncExchangeActive(status);
}

/**
 * Background-first: routine sync/reconcile/transfer progress is silent. The
 * home banner surfaces only a problem or a decision the owner must make
 * (failed verification, fenced device); conflict and duplicate decisions
 * have their own home popup/banner.
 */
export function shouldShowBootstrapBanner(
  boot: SyncActivityBootstrap | null | undefined,
): boolean {
  return boot?.state === 'verify-failed' || boot?.state === 'fenced';
}
