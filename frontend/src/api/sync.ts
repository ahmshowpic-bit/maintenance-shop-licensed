import { request } from './client';

export interface SyncSkipped { tbl: string; remoteId: number; why: string }
export interface SyncRunResult {
  sent: number; acknowledged: number; received: number; updated: number;
  questions: number; pending: number; conflicts: number; notices: number; dropped: number;
  skipped: SyncSkipped[];
}
export interface SyncStatus { pending: number; conflicts: number; notices: number; dropped: number }
export interface SyncNotice { id: number; tbl: string; remoteId: number; localId: number | null; at: string; label: string }
export interface SyncConflictField { column: string; local: unknown; remote: unknown }
export interface SyncConflict {
  id: number; tbl: string; remoteId: number; localId: number; reason: 'changed-here' | 'missing-reference'; at: string;
  fields: SyncConflictField[];
  /** the row in his words («DV-0001», «محمد») */
  label: string;
}
/** A payment the exchange did not count twice: shown next to the questions, one action puts it back. */
export interface SyncDropped { id: number; tbl: string; at: string; amount: number; label: string; note: string | null }

/** The exchange with the phone. It runs by itself when the program opens; these read the result and take his answers. */
export const syncApi = {
  status: async () => (await request<SyncStatus>({ method: 'GET', url: '/sync' })).data,
  conflicts: async () => (await request<SyncConflict[]>({ method: 'GET', url: '/sync/conflicts' })).data,
  notices: async () => (await request<SyncNotice[]>({ method: 'GET', url: '/sync/notices' })).data,
  dropped: async () => (await request<SyncDropped[]>({ method: 'GET', url: '/sync/dropped' })).data,
  resolve: async (id: number, choice: 'local' | 'remote' | 'dropped') =>
    (await request<{ resolved: true }>({ method: 'POST', url: '/sync/conflicts/resolve', data: { id, choice } })).data,
  resolveNotice: async (id: number, choice: 'deleted-here' | 'kept') =>
    (await request<{ resolved: true }>({ method: 'POST', url: '/sync/notices/resolve', data: { id, choice } })).data,
  restoreDropped: async (id: number) =>
    (await request<{ createdId: number }>({ method: 'POST', url: '/sync/dropped/restore', data: { id } })).data,
};
