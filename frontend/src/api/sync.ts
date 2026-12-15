import { request } from './client';

export interface SyncSkipped { tbl: string; remoteId: number; why: string }
export interface SyncRunResult {
  sent: number; acknowledged: number; received: number; updated: number;
  questions: number; pending: number; conflicts: number; notices: number; dropped: number;
  skipped: SyncSkipped[];
}
export interface SyncLastRun { at: string; sent: number; received: number; updated: number; questions: number; pending: number }
export interface SyncProblem { at: string; kind: 'skipped' | 'error'; message: string }
/** One row of the "what moved lately" list: which row, in his words, and which way it went. */
export interface SyncRecent {
  key: string; tbl: string; label: string; op: 'insert' | 'update'; at: string; direction: 'in' | 'out';
}
export interface SyncStatus {
  pending: number; conflicts: number; notices: number; dropped: number;
  last: SyncLastRun | null;
  problem: SyncProblem | null;
}
export interface SyncNotice { id: number; tbl: string; remoteId: number; localId: number | null; at: string; label: string }
export interface SyncConflictField { column: string; local: unknown; remote: unknown }
export interface SyncConflict {
  id: number; tbl: string; remoteId: number; localId: number; reason: 'changed-here' | 'missing-reference'; at: string;
  fields: SyncConflictField[];
  /** the row in his words («DV-0001», «محمد») */
  label: string;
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
export const syncApi = {
  status: async () => (await request<SyncStatus>({ method: 'GET', url: '/sync' })).data,
  recent: async () => (await request<SyncRecent[]>({ method: 'GET', url: '/sync/recent' })).data,
  conflicts: async () => (await request<SyncConflict[]>({ method: 'GET', url: '/sync/conflicts' })).data,
  notices: async () => (await request<SyncNotice[]>({ method: 'GET', url: '/sync/notices' })).data,
  dropped: async () => (await request<SyncDropped[]>({ method: 'GET', url: '/sync/dropped' })).data,
  resolve: async (id: number, choice: 'local' | 'remote' | 'dropped') =>
    (await request<{ resolved: true }>({ method: 'POST', url: '/sync/conflicts/resolve', data: { id, choice } })).data,
  resolveNotice: async (id: number, choice: 'deleted-here' | 'kept') =>
    (await request<{ resolved: true }>({ method: 'POST', url: '/sync/notices/resolve', data: { id, choice } })).data,
  dismissSuspect: async (id: number) =>
    (await request<{ dismissed: true }>({ method: 'POST', url: '/sync/dropped/dismiss', data: { id } })).data,
  restoreDropped: async (id: number) =>
    (await request<{ createdId: number }>({ method: 'POST', url: '/sync/dropped/restore', data: { id } })).data,
};
