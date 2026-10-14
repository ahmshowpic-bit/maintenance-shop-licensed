import type { LicenseStatus } from '@shared/types/license';
import { request } from './client';

export const licenseApi = {
  status: async () => (await request<LicenseStatus>({ method: 'GET', url: '/license/status' })).data,
  activate: async (code: string) => (await request<LicenseStatus>({ method: 'POST', url: '/license/activate', data: { code } })).data,
};
