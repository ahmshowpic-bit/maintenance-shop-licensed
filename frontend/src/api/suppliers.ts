import type {
  InvoiceResult, NewInvoiceBody, NewPurchaseBody, PaymentBody, PaymentResult, PurchaseResult, SupplierBody, SupplierListQuery, SupplierReturnBody,
  SupplierReturnResult, SupplierReturnRow, SupplierRow, SupplierStatement, SupplierSummary,
} from '@shared/types/parties';
import { fundField } from '@/modules/treasury/lib/drawerFunding';
import { request } from './client';

export const suppliersApi = {
  async list(q: SupplierListQuery) {
    const r = await request<SupplierRow[]>({ method: 'GET', url: '/suppliers', params: q });
    return r.data;
  },
  summary: async () => (await request<SupplierSummary>({ method: 'GET', url: '/suppliers/summary' })).data,
  statement: async (id: number) => (await request<SupplierStatement>({ method: 'GET', url: `/suppliers/${id}/statement` })).data,
  create: async (body: SupplierBody) => (await request<SupplierRow>({ method: 'POST', url: '/suppliers', data: body })).data,
  update: async (id: number, body: Partial<SupplierBody>) => (await request<SupplierRow>({ method: 'PATCH', url: `/suppliers/${id}`, data: body })).data,
  remove: async (id: number) => { await request({ method: 'DELETE', url: `/suppliers/${id}` }); },
  addPurchase: async (id: number, body: NewPurchaseBody) => (await request<PurchaseResult>({ method: 'POST', url: `/suppliers/${id}/purchases`, data: { ...body, ...fundField() } })).data,
  addInvoice: async (id: number, body: NewInvoiceBody) => (await request<InvoiceResult>({ method: 'POST', url: `/suppliers/${id}/invoices`, data: { ...body, ...fundField() } })).data,
  removePurchase: async (id: number, purchaseId: number) => { await request({ method: 'DELETE', url: `/suppliers/${id}/purchases/${purchaseId}` }); },
  restorePurchase: async (id: number, purchaseId: number) => { await request({ method: 'POST', url: `/suppliers/${id}/purchases/${purchaseId}/restore` }); },
  returns: async (id: number) => (await request<SupplierReturnRow[]>({ method: 'GET', url: `/suppliers/${id}/returns` })).data,
  addReturn: async (id: number, body: SupplierReturnBody) => (await request<SupplierReturnResult>({ method: 'POST', url: `/suppliers/${id}/returns`, data: body })).data,
  pay: async (id: number, body: PaymentBody) => (await request<PaymentResult>({ method: 'POST', url: `/suppliers/${id}/payments`, data: { ...body, ...fundField() } })).data,
};
