import type { AndroidBackupInfo, DriveBackupsInfo } from '@shared/types/settings';
import { request } from './client';

/** The Android backups the phone left in the same hidden Google Drive folder as the Windows ones. Read-only on Drive. */
export const androidBackupApi = {
  list: async () => (await request<AndroidBackupInfo[]>({ method: 'GET', url: '/settings/cloud-backup/android' })).data,
  restore: async (id: string, pin: string) =>
    (await request<{ staged: true; name: string }>({
      method: 'POST', url: `/settings/cloud-backup/android/${encodeURIComponent(id)}/restore`, data: { pin }, timeout: 0,
    })).data,
};

/** Both kinds in one answer (the card's two lists): this device's Windows backups and the phone's. Read-only on Drive; a restore never deletes anything. */
export const driveBackupsApi = {
  list: async () => (await request<DriveBackupsInfo>({ method: 'GET', url: '/settings/cloud-backup/backups' })).data,
  restore: async (kind: 'windows' | 'android', id: string, pin: string) =>
    (await request<{ staged: true; name: string }>({
      method: 'POST', url: `/settings/cloud-backup/${kind}/${encodeURIComponent(id)}/restore`, data: { pin }, timeout: 0,
    })).data,
};
