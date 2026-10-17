import type { BackupInfo, SettingsData, ShopInfoBody } from '@shared/types/settings';
import { downloadFile, request, uploadRaw } from './client';

export const settingsApi = {
  get: async () => (await request<SettingsData>({ method: 'GET', url: '/settings' })).data,
  update: async (b: ShopInfoBody) => (await request<SettingsData>({ method: 'PUT', url: '/settings', data: b })).data,
  pinVerify: async (pin: string) => { await request({ method: 'POST', url: '/settings/pin/verify', data: { pin } }); },
  pinSet: async (pin: string, currentPin?: string) => (await request<{ recoveryKey: string }>({ method: 'PUT', url: '/settings/pin', data: currentPin ? { pin, currentPin } : { pin } })).data,
  pinDisable: async (pin: string) => { await request({ method: 'POST', url: '/settings/pin/disable', data: { pin } }); },
  pinRecover: async (recoveryKey: string) => { await request({ method: 'POST', url: '/settings/pin/recover', data: { recoveryKey } }); },
  backups: async () => (await request<BackupInfo[]>({ method: 'GET', url: '/settings/backups' })).data,
  createBackup: async (password: string) => (await request<BackupInfo>({ method: 'POST', url: '/settings/backups', data: { password } })).data,
  verify: async (name: string, password: string) => (await request<{ createdAt: string; dbBytes: number }>({ method: 'POST', url: `/settings/backups/${name}/verify`, data: { password }, timeout: 0 })).data,
  restore: async (name: string, password: string) => (await request<{ staged: true; name: string }>({ method: 'POST', url: `/settings/backups/${name}/restore`, data: { password, confirm: true }, timeout: 0 })).data,
  remove: async (name: string) => { await request({ method: 'DELETE', url: `/settings/backups/${name}` }); },
  download: (name: string) => downloadFile(`/settings/backups/${name}/file`, name),
  importFile: (file: File) => uploadRaw<BackupInfo>('/settings/backups/import', file),
};
