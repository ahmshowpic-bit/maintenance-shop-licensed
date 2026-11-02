import type { DashboardData, ForecastData, PeriodKind, ReportSummary } from '@shared/types/reports';
import { request } from './client';

export const reportsApi = {
  dashboard: async (month?: string) => (await request<DashboardData>({ method: 'GET', url: '/dashboard', ...(month ? { params: { month } } : {}) })).data,
  forecast: async (months = 12) => (await request<ForecastData>({ method: 'GET', url: '/reports/forecast', params: { months } })).data,
  summary: async (period: PeriodKind, from?: string, to?: string) =>
    (await request<ReportSummary>({ method: 'GET', url: '/reports/summary', params: { period, ...(period === 'custom' ? { from, to } : {}) } })).data,
};
