import type { DashboardData, PeriodKind, ReportSummary } from '@shared/types/reports';
import { request } from './client';

export const reportsApi = {
  dashboard: async () => (await request<DashboardData>({ method: 'GET', url: '/dashboard' })).data,
  summary: async (period: PeriodKind, from?: string, to?: string) =>
    (await request<ReportSummary>({ method: 'GET', url: '/reports/summary', params: { period, ...(period === 'custom' ? { from, to } : {}) } })).data,
};
