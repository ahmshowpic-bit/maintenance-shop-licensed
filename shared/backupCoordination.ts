/**
 * One daily Drive backup per account, coordinated between the two devices.
 *
 * Owner rule: «النسخ الاحتياطي المفروض يشتغل علي جهاز واحد بس مش الاتنين...
 * المفروض يكون في تنسيق بينهم مين اللي غايب ومرفعش والتاني يرفع مكانه».
 * Both devices were uploading the same shop's copy to the same account every
 * day. Now the computer is the designated uploader while it is present; the
 * phone uploads only when the computer is absent (heartbeat expired) or its
 * last copy is stale. A claim published with the presence heartbeat stops a
 * simultaneous second upload; a stale claim expires so a crashed uploader
 * never blocks the day. A manual backup is always allowed and satisfies the
 * day for both. Drive stays backup-only; this rides the presence document.
 */
export const BACKUP_CLAIM_TTL_MS = 45 * 60_000;
export const BACKUP_STALE_MS = 24 * 3_600_000;

export interface BackupCoordinationState {
  ownClaimDay: string | null; ownClaimAt: string | null;
  ownDoneDay: string | null; ownDoneAt: string | null;
  peerClaimDay: string | null; peerClaimAt: string | null;
  peerDoneDay: string | null; peerDoneAt: string | null;
}
export const emptyBackupCoordination = (): BackupCoordinationState => ({
  ownClaimDay: null, ownClaimAt: null, ownDoneDay: null, ownDoneAt: null,
  peerClaimDay: null, peerClaimAt: null, peerDoneDay: null, peerDoneAt: null,
});

export const backupDayOf = (nowMs: number): string => {
  const d = new Date(nowMs);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

export type BackupDecision =
  | { action: 'upload'; reason: 'manual' | 'primary' | 'peer-absent' | 'peer-stale' | 'claim-expired' }
  | { action: 'skip'; reason: 'done-today' | 'peer-claimed' | 'peer-responsible' };

/** Pure decision, fake-clock/presence testable. `role` is this device. */
export function decideDailyBackup(args: {
  role: 'pc' | 'android'; nowMs: number; manual?: boolean;
  peerOnline: boolean | null; state: BackupCoordinationState;
}): BackupDecision {
  const { role, nowMs, state } = args;
  if (args.manual) return { action: 'upload', reason: 'manual' };
  const today = backupDayOf(nowMs);
  if (state.ownDoneDay === today || state.peerDoneDay === today) return { action: 'skip', reason: 'done-today' };
  const claimAt = state.peerClaimAt ? Date.parse(state.peerClaimAt) : NaN;
  const peerClaimFresh = state.peerClaimDay === today && Number.isFinite(claimAt) && nowMs - claimAt < BACKUP_CLAIM_TTL_MS;
  if (peerClaimFresh) return { action: 'skip', reason: 'peer-claimed' };
  if (role === 'pc') return { action: 'upload', reason: state.peerClaimDay === today ? 'claim-expired' : 'primary' };
  // Phone: cover only for an absent computer, or one whose copy went stale.
  if (args.peerOnline === false) return { action: 'upload', reason: 'peer-absent' };
  const peerDoneAt = state.peerDoneAt ? Date.parse(state.peerDoneAt) : NaN;
  if (args.peerOnline === null && (!Number.isFinite(peerDoneAt) || nowMs - peerDoneAt >= BACKUP_STALE_MS)) {
    return { action: 'upload', reason: 'peer-stale' };
  }
  return { action: 'skip', reason: 'peer-responsible' };
}

/** Who is expected to upload next, for the status line. */
export function backupResponsible(role: 'pc' | 'android', peerOnline: boolean | null): 'pc' | 'android' {
  if (role === 'pc') return 'pc';
  return peerOnline === false ? 'android' : 'pc';
}
