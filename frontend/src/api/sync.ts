import { request } from './client';
import type { AxiosRequestConfig } from 'axios';

// The first sync read waits for the worker's ready signal or the 20-second in-process fallback.
// Leave time for that decision and the reply so Settings does not show a startup error too early.
const syncRequest = <T>(config: AxiosRequestConfig) => request<T>({ ...config, timeout: 30_000 });

export interface SyncSkipped { tbl: string; remoteId: number; why: string }
export interface SyncRunResult {
  sent: number; acknowledged: number; received: number; updated: number;
  questions: number; pending: number; conflicts: number; notices: number; dropped: number;
  skipped: SyncSkipped[];
  /** publish/contained exchange failures this run (count only; detail stays local) */
  failed?: number;
}
export interface SyncAttention { rejected: number; filtered: number; dropped: number }
export interface SyncHeadlineMismatch { key: 'profit' | 'drawer' | 'stockValue' | 'customerRemaining' | 'supplierDue'; label: string; own: number; peer: number }
export interface SyncLastRun { at: string; sent: number; received: number; updated: number; questions: number; pending: number }
export interface SyncProblem { at: string; kind: 'skipped' | 'error'; message: string; /** the raw reason, shown as a second muted line and kept out of the sentence */ detail?: string }
/** The same repair entered on both devices: two codes for one repair, and he decides what happens to them. */
export interface SyncDuplicate {
  id: number; tbl: 'repairs'; aId: number; bId: number; aLabel: string; bLabel: string; customer: string;
  score: 'exact' | 'close'; at: string;
}
export interface MergeDuplicateResult {
  survivorId: number; survivorCode: string; removedId: number; removedCode: string;
  movedParts: number; movedPayments: number; movedHistory: number; droppedParts: number; droppedPayments: number;
  copied: string[]; reversed: { capital: number; profit: number } | null;
}
export interface SyncListenerHealth { state: 'attaching' | 'live' | 'error'; delivered: number; lastAt: string | null; reason: string | null }
/** Where linking this computer and a phone stands. `fenced` = this computer is not the authorised one any more. */
export type BootstrapState = 'unpaired' | 'pairing' | 'bootstrapping' | 'verifying' | 'verified' | 'verify-failed' | 'fenced';
export interface BootstrapStatus {
  state: BootstrapState;
  generation: number;
  /** a short machine word for why (e.g. 'pairing-expired'); the card turns it into his language, never shows it raw */
  detail: string | null;
  chunksDone: number;
  chunksTotal: number;
  /** the pairing code currently on screen, while it is still valid */
  pairingCode: string | null;
  pairingExpiresAt: string | null;
  /** shown once after first link/recovery, until he confirms he wrote it down */
  recoveryCodeOnce: string | null;
  /** visible-first transfer sections; optional so an older backend answer still renders */
  sections?: Array<{ key: string; label: string; state: 'done' | 'current' | 'pending' }>;
  /** phone heartbeat last seen (server-stamped) */
  peerLastSeenAt?: string | null;
  lastExchangeAt?: string | null;
  /** the one time both devices show: the later of this device's last exchange and the other device's */
  sharedLastExchangeAt?: string | null;
  /** true = phone heartbeat fresh, false = expired (closed/offline), null = never seen */
  peerOnline?: boolean | null;
  /** transfer waiting on the offline phone: paused, resumes by itself when it reopens */
  transferPaused?: boolean;
  reconciling?: boolean;
  reconcileState?: string | null;
  stalled?: boolean;
}
export interface SyncReviewEntry { id: number; at: string; tbl: string; uid: string | null; localId: number | null; column: string | null; reason: string; kept: string | null; lost: string | null; keptAuthor: string | null; lostAuthor: string | null }
export interface SyncPendingRow { tbl: string; uid: string | null; seq: number; sentAt: string | null; ackedAt: string | null; label: string | null }
export interface SyncStatus {
  pending: number; conflicts: number; notices: number; dropped: number;
  /** The unacknowledged rows themselves, named, so the card says which rows and not only how many. */
  pendingRows?: SyncPendingRow[];
  /** pairing/transfer state; optional so an older backend answer still renders */
  bootstrap?: BootstrapStatus | null;
  /** rows held here because the row they point at has not arrived: they apply by themselves, nothing to answer */
  waiting?: number;
  /** rows the automatic pass still cannot place on the peer after its attempt budget: the only case worth a line */
  reconcileUnresolved?: Array<{ tbl: string; count: number }>;
  last: SyncLastRun | null;
  problem: SyncProblem | null;
  /** the feed that makes sync instant; null when it is not running at all */
  listener: SyncListenerHealth | null;
  listenerWhy: 'no-config' | 'no-session' | 'sdk' | null;
  listenerError: string | null;
  /** false = account disconnected on this computer; sync stopped until reconnect (optional for older backends) */
  signedIn?: boolean;
  sessionActionNeeded?: boolean;
  grantLinked?: boolean;
  needsReauth?: boolean; needsReauthAt?: string | null; needsReauthEvidence?: string | null; tokenRenewedAt?: string | null;
  /** The engine has not answered in time: the program is fine, this card is showing the last truth it had. */
  workerStalled?: boolean;
  /** 'in-process' = the engine is running inside the program because its own thread could not start. */
  engineMode?: 'worker' | 'child' | 'off';
}
/** A movement that was returned: which movement, which quantity, which device, and what the balance was. */
export interface SyncReport { id: number; tbl: string; remoteId: number; peer: string | null; detail: string; at: string }
export interface SyncNotice { id: number; tbl: string; remoteId: number; localId: number | null; at: string; label: string }
export interface SyncConflictField { column: string; local: unknown; remote: unknown }
export interface SyncConflict {
  id: number; tbl: string; remoteId: number; localId: number; reason: 'changed-here' | 'missing-reference' | 'rejected'; at: string;
  fields: SyncConflictField[];
  /** the row in his words («DV-0001», «محمد») */
  label: string;
  /** for a row the database refused: the sentence he reads — which row, which device, why */
  detail: string | null;
  /** which device it came from ('phone' | 'pc') */
  peer: string | null;
}
/** A payment the exchange did not count twice: shown next to the questions, one action puts it back. */
export interface SyncDropped {
  id: number; tbl: string; at: string; amount: number; label: string; note: string | null;
  /** folded = counted once (he can record it again) | suspect = both counted, it might be the same payment */
  kind: 'folded' | 'suspect';
  /** for a suspect note: the two times */
  aAt?: string; bAt?: string;
}

/** The exchange with the phone. It runs by itself when the program opens; these read the result and take his answers. */
export interface SyncCompareTable { tbl: string; rows: number; deleted: number; duplicates: number }
export interface SyncCompareRow { rowUid: string; tuple: Record<string, string | number | null>; displayName?: string }
export type SyncCompareLists = Record<'capital_transactions' | 'profit_transactions' | 'repair_payments' | 'stock_movements', SyncCompareRow[]>;
export interface SyncCompareSession { sessionId: string; generation: number; device: 'pc' | 'android'; own: SyncCompareLists; peer: SyncCompareLists | null; peerReady: boolean; excludedWithoutUid: number; peerExcludedWithoutUid?: number }
export interface SyncCompareSelection { tbl: keyof SyncCompareLists; rowUid: string }
export interface SyncCompareOwing { uid: string | null; name: string; repairs: number; billed: number; paid: number; owed: number }
/** One line of the sync diagnostic recorder (core/sync/diagnostics). Counts and gate names, never personal data. */
export interface SyncDiagLine {
  at: string; gate: string; outcome: 'ok' | 'ok-with-errors' | 'blocked' | 'failed' | 'idle';
  sent?: number; received?: number; bytes?: number; ms?: number; error?: string;
  bootstrap?: string; detail?: string | null; shopId?: boolean; session?: boolean; listener?: string;
  closedWaiting?: number; openWaiting?: number; waitingCandidates?: number; waitingResolved?: number;
}

export const syncApi = {
  attention: async () => (await syncRequest<SyncAttention>({ method: 'GET', url: '/sync/attention' })).data,
  headlineMismatches: async () => (await syncRequest<SyncHeadlineMismatch[]>({ method: 'GET', url: '/sync/headline-mismatches' })).data,
  compareResendCreate: async () => (await syncRequest<SyncCompareSession>({ method: 'POST', url: '/sync/compare-resend/session', data: {} })).data,
  /** the shop's current session: creates one if there is none, joins it if there is */
  compareResendRead: async (sessionId: string) => (await syncRequest<SyncCompareSession>({ method: 'GET', url: '/sync/compare-resend', params: { session: sessionId } })).data,
  compareResendPublish: async (sessionId: string) => (await syncRequest<SyncCompareSession>({ method: 'POST', url: `/sync/compare-resend/${encodeURIComponent(sessionId)}/publish`, data: {} })).data,
  compareResendRows: async (rows: SyncCompareSelection[]) => (await syncRequest<{ reJournaled: number }>({ method: 'POST', url: '/sync/compare-resend/resend', data: { rows } })).data,
  status: async () => (await syncRequest<SyncStatus>({ method: 'GET', url: '/sync' })).data,
  /** «حاول تاني»: run one exchange now instead of waiting for the next tick */
  runNow: async () => (await syncRequest<unknown>({ method: 'POST', url: '/sync/run', data: {} })).data,
  /** «تشخيص المزامنة»: the recorder's last lines, and its switch */
  diag: async () => (await syncRequest<{ enabled: boolean; lines: SyncDiagLine[] }>({ method: 'GET', url: '/sync/diag' })).data,
  diagFlag: async (on: boolean) => (await syncRequest<{ enabled: boolean }>({ method: 'POST', url: '/sync/diag/flag', data: { on } })).data,
  diagClear: async () => (await syncRequest<{ cleared: true; enabled: boolean }>({ method: 'POST', url: '/sync/diag/clear', data: {} })).data,
  reportRendererRejection: async (message: string) => (await syncRequest<{ recorded: true }>({ method: 'POST', url: '/sync/diag/renderer-rejection', data: { message } })).data,
  review: async () => (await syncRequest<SyncReviewEntry[]>({ method: 'GET', url: '/sync/review' })).data,
  reviewResolve: async (id: number, choice: 'kept' | 'lost') => (await syncRequest<{ resolved: true }>({ method: 'POST', url: `/sync/review/${id}/resolve`, data: { choice } })).data,
  conflicts: async () => (await syncRequest<SyncConflict[]>({ method: 'GET', url: '/sync/conflicts' })).data,
  /** what the exchange returned rather than applied: a movement that lost, in his words */
  reports: async () => (await syncRequest<SyncReport[]>({ method: 'GET', url: '/sync/reports' })).data,
  reportsSeen: async () => (await syncRequest<{ seen: number }>({ method: 'POST', url: '/sync/reports/seen' })).data,
  notices: async () => (await syncRequest<SyncNotice[]>({ method: 'GET', url: '/sync/notices' })).data,
  dropped: async () => (await syncRequest<SyncDropped[]>({ method: 'GET', url: '/sync/dropped' })).data,
  duplicates: async () => (await syncRequest<SyncDuplicate[]>({ method: 'GET', url: '/sync/duplicates' })).data,
  /** «ادمجهم»: the two copies become one, and the answer says exactly what moved and what was reversed. */
  mergeDuplicate: async (id: number) =>
    (await syncRequest<MergeDuplicateResult>({ method: 'POST', url: `/repairs/duplicates/${id}/merge` })).data,
  /** «سيبهم»: the pair is answered and never raised again; nothing is changed. */
  leaveDuplicate: async (id: number) =>
    (await syncRequest<{ left: true }>({ method: 'POST', url: `/repairs/duplicates/${id}/leave` })).data,
  resolve: async (id: number, choice: 'local' | 'remote' | 'dropped') =>
    (await syncRequest<{ resolved: true }>({ method: 'POST', url: '/sync/conflicts/resolve', data: { id, choice } })).data,
  resolveNotice: async (id: number, choice: 'deleted-here' | 'kept') =>
    (await syncRequest<{ resolved: true }>({ method: 'POST', url: '/sync/notices/resolve', data: { id, choice } })).data,
  dismissSuspect: async (id: number) =>
    (await syncRequest<{ dismissed: true }>({ method: 'POST', url: '/sync/dropped/dismiss', data: { id } })).data,
  restoreDropped: async (id: number) =>
    (await syncRequest<{ createdId: number }>({ method: 'POST', url: '/sync/dropped/restore', data: { id } })).data,
  /** Show a pairing code for a new phone. The old phone is cut off the moment the code appears. */
  startPairing: async () =>
    (await syncRequest<{ code: string; expiresAt: string }>({ method: 'POST', url: '/sync/pairing/code' })).data,
  /** Recovery after a format, with the offline code he wrote down. A new code then appears once in the status. */
  recover: async (code: string) =>
    (await syncRequest<{ generation: number }>({ method: 'POST', url: '/sync/recovery', data: { code } })).data,
  /** He wrote the one-time recovery code down: stop showing it. */
  confirmRecoverySaved: async () =>
    (await syncRequest<{ ok: true }>({ method: 'POST', url: '/sync/recovery/saved' })).data,};
