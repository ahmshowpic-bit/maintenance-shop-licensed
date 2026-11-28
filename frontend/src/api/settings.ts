import type { BackupInfo, SettingsData, ShopInfoBody } from '@shared/types/settings';
import type { ActivityRow, LockInfo, LoginPeople, LoginResult, ShiftSummary, TechnicianInfo } from '@shared/types/staff';
import { downloadFile, request, setActorToken, uploadRaw } from './client';

export interface CloudBackupStatus {
  available: boolean; state: 'off' | 'connected' | 'needs_reauth'; lastSuccessAt: string | null; lastError: string | null; nextAttemptAt: string | null; changesPending: boolean; running: boolean;
}

export const settingsApi = {
  get: async () => (await request<SettingsData>({ method: 'GET', url: '/settings' })).data,
  update: async (b: ShopInfoBody) => (await request<SettingsData>({ method: 'PUT', url: '/settings', data: b })).data,
  pinVerify: async (pin: string) => { await request({ method: 'POST', url: '/settings/pin/verify', data: { pin } }); },
  pinSet: async (pin: string, currentPin?: string) => {
    const r = (await request<{ recoveryKey: string }>({ method: 'PUT', url: '/settings/pin', data: currentPin ? { pin, currentPin } : { pin } })).data;
    try { await settingsApi.login('manager', pin); } catch { /* the lock screen will ask again */ }       // keeps the manager signed in right after turning the lock on / changing the PIN
    return r;
  },
  pinDisable: async (pin: string) => { await request({ method: 'POST', url: '/settings/pin/disable', data: { pin } }); setActorToken(''); },
  pinRecover: async (recoveryKey: string) => { await request({ method: 'POST', url: '/settings/pin/recover', data: { recoveryKey } }); setActorToken(''); },
  // ---- who is using the program
  people: async () => (await request<LoginPeople>({ method: 'GET', url: '/settings/auth/people' })).data,
  login: async (who: 'manager' | number, pin: string) => {
    const r = (await request<LoginResult>({ method: 'POST', url: '/settings/auth/login', data: { who, pin } })).data;
    setActorToken(r.token);
    return r;
  },
  guest: async () => {
    const r = (await request<LoginResult>({ method: 'POST', url: '/settings/auth/guest', data: {} })).data;
    setActorToken(r.token);
    return r;
  },
  logout: async () => { try { await request({ method: 'POST', url: '/settings/auth/logout', data: {} }); } finally { setActorToken(''); } },
  lockInfo: async () => (await request<LockInfo>({ method: 'GET', url: '/settings/lock-info' })).data,
  shiftSummary: async () => (await request<ShiftSummary>({ method: 'GET', url: '/settings/shift-summary' })).data,
  staff: async () => (await request<TechnicianInfo[]>({ method: 'GET', url: '/settings/staff' })).data,
  staffCreate: async (b: { name: string; pin: string }) => (await request<TechnicianInfo>({ method: 'POST', url: '/settings/staff', data: b })).data,
  staffUpdate: async (id: number, b: { name?: string; pin?: string; active?: boolean }) => (await request<TechnicianInfo>({ method: 'PUT', url: `/settings/staff/${id}`, data: b })).data,
  activity: async (actor?: string) => (await request<ActivityRow[]>({ method: 'GET', url: '/settings/staff/activity', params: { limit: 100, ...(actor ? { actor } : {}) } })).data,
  cloudBackup: async () => (await request<CloudBackupStatus>({ method: 'GET', url: '/settings/cloud-backup' })).data,
  cloudConnect: async (passphrase?: string) => (await request<CloudBackupStatus>({ method: 'POST', url: '/settings/cloud-backup/connect', data: passphrase ? { passphrase } : {}, timeout: 0 })).data,
  cloudRun: async () => (await request<CloudBackupStatus>({ method: 'POST', url: '/settings/cloud-backup/run', data: {}, timeout: 0 })).data,
  cloudDisconnect: async () => (await request<CloudBackupStatus>({ method: 'DELETE', url: '/settings/cloud-backup/connect' })).data,
  backups: async () => (await request<BackupInfo[]>({ method: 'GET', url: '/settings/backups' })).data,
  createBackup: async (password: string) => (await request<BackupInfo>({ method: 'POST', url: '/settings/backups', data: { password } })).data,
  verify: async (name: string, password: string) => (await request<{ createdAt: string; dbBytes: number }>({ method: 'POST', url: `/settings/backups/${name}/verify`, data: { password }, timeout: 0 })).data,
  restore: async (name: string, password: string) => (await request<{ staged: true; name: string }>({ method: 'POST', url: `/settings/backups/${name}/restore`, data: { password, confirm: true }, timeout: 0 })).data,
  remove: async (name: string) => { await request({ method: 'DELETE', url: `/settings/backups/${name}` }); },
  download: (name: string) => downloadFile(`/settings/backups/${name}/file`, name),
  importFile: (file: File) => uploadRaw<BackupInfo>('/settings/backups/import', file),
};
