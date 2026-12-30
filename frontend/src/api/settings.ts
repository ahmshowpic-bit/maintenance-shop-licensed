import type { BackupInfo, CloudBackupStatus, SettingsData, ShopInfoBody } from '@shared/types/settings';
import type { ActivityRow, LockInfo, LoginPeople, LoginResult, ShiftSummary, TechnicianInfo } from '@shared/types/staff';
import { downloadFile, request, setActorToken, uploadRaw } from './client';

/** Cloud-backup status as the server sends it: the shared shape plus whether the 4-digit backup code is saved yet. */
export type CloudBackupStatusFull = CloudBackupStatus & { hasBackupPassword?: boolean;
  backupCoordination?: { ownDoneAt: string | null; peerDoneAt: string | null }; peerOnline?: boolean | null };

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
  backups: async () => (await request<BackupInfo[]>({ method: 'GET', url: '/settings/backups' })).data,
  // timeout 0: this is the button he presses on a 77 MB database. The 20s default cut the answer off in the middle and the
  // window then said «تعذّر الاتصال بخدمة البرنامج المحلية» while the server was quietly writing the backup. verify and
  // restore already wait without a limit; the copy he waits for must too.
  createBackup: async (password: string) => (await request<BackupInfo>({ method: 'POST', url: '/settings/backups', data: { password }, timeout: 0 })).data,
  verify: async (name: string, password: string) => (await request<{ createdAt: string; dbBytes: number }>({ method: 'POST', url: `/settings/backups/${name}/verify`, data: { password }, timeout: 0 })).data,
  restore: async (name: string, password: string) => (await request<{ staged: true; name: string }>({ method: 'POST', url: `/settings/backups/${name}/restore`, data: { password, confirm: true }, timeout: 0 })).data,
  remove: async (name: string) => { await request({ method: 'DELETE', url: `/settings/backups/${name}` }); },
  download: (name: string) => downloadFile(`/settings/backups/${name}/file`, name),
  cloudStatus: async () => (await request<CloudBackupStatusFull>({ method: 'GET', url: '/settings/cloud-backup' })).data,
  /** link the Google account only (the sign-in path): no backup password asked, none stored */
  cloudLink: async () => (await request<CloudBackupStatusFull>({ method: 'POST', url: '/settings/cloud-backup/link', data: {} })).data,
  cloudConnect: async (password: string) => (await request<CloudBackupStatusFull>({ method: 'POST', url: '/settings/cloud-backup/connect', data: { password } })).data,
  /** choose the 4-digit backup code for an account linked through sign-in; the first copy is uploaded right away */
  cloudSetPassword: async (password: string) => (await request<CloudBackupStatusFull>({ method: 'POST', url: '/settings/cloud-backup/password', data: { password } })).data,
  cloudRun: async () => (await request<CloudBackupStatusFull>({ method: 'POST', url: '/settings/cloud-backup/run', data: {}, timeout: 0 })).data,
  cloudDisconnect: async () => (await request<CloudBackupStatusFull>({ method: 'DELETE', url: '/settings/cloud-backup/connect' })).data,
  importFile: (file: File) => uploadRaw<BackupInfo>('/settings/backups/import', file),
};
