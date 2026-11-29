import type { AndroidBackupInfo } from '@shared/types/settings';
import { request } from './client';

/** The Android backups the phone left in the same hidden Google Drive folder as the Windows ones. Read-only on Drive. */
export const androidBackupApi = {
  list: async () => (await request<AndroidBackupInfo[]>({ method: 'GET', url: '/settings/cloud-backup/android' })).data,
  restore: async (id: string, pin: string) =>
    (await request<{ staged: true; name: string }>({
      method: 'POST', url: `/settings/cloud-backup/android/${encodeURIComponent(id)}/restore`, data: { pin }, timeout: 0,
    })).data,
};
