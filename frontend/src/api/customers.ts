import type { CustomerBody, CustomerListQuery, CustomerRow, CustomerSummary } from '@shared/types/parties';
import { request } from './client';

export const customersApi = {
  async list(q: CustomerListQuery) {
    const r = await request<CustomerRow[]>({ method: 'GET', url: '/customers', params: q });
    return { rows: r.data, total: r.meta.total ?? 0 };
  },
  summary: async () => (await request<CustomerSummary>({ method: 'GET', url: '/customers/summary' })).data,
  get: async (id: number) => (await request<CustomerRow>({ method: 'GET', url: `/customers/${id}` })).data,
  create: async (body: CustomerBody) => (await request<CustomerRow>({ method: 'POST', url: '/customers', data: body })).data,
  /** تثبيت / إلغاء التثبيت (3 عملاء كحد أقصى، يفرضه الخادم). */
  pin: async (id: number, pinned: boolean) => (await request<CustomerRow>({ method: 'POST', url: `/customers/${id}/pin`, data: { pinned } })).data,
  update: async (id: number, body: Partial<CustomerBody>) => (await request<CustomerRow>({ method: 'PATCH', url: `/customers/${id}`, data: body })).data,
  remove: async (id: number) => { await request({ method: 'DELETE', url: `/customers/${id}` }); },
};
