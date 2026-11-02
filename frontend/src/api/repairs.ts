import type {
  AddPaymentInput, ApiWarning, ChangeStatusInput, ConvertQuickInput, CreateRepairInput, PartLineInput, QuickRepairInput, RemoveRepairResult, RepairDetails, RepairListQuery,
  RepairListRow, RepairSummary, UpdatePaymentInput, UpdatePricingInput, UpdateRepairInfoInput,
} from '@shared/types/repairs';
import { request } from './client';

/** A write that succeeded, plus the notices the owner should see (e.g. delivered with a balance). */
export interface Written<T> { data: T; warnings: ApiWarning[] }
const warningsOf = (meta: Record<string, unknown>): ApiWarning[] => (Array.isArray(meta.warnings) ? (meta.warnings as ApiWarning[]) : []);
async function write<T>(config: Parameters<typeof request>[0]): Promise<Written<T>> {
  const r = await request<T>(config);
  return { data: r.data, warnings: warningsOf(r.meta) };
}

const base = '/repairs';
export const repairsApi = {
  async list(q: RepairListQuery) {
    const r = await request<RepairListRow[]>({ method: 'GET', url: base, params: q });
    return { rows: r.data, total: r.meta.total ?? 0, page: r.meta.page ?? 1, pageSize: r.meta.pageSize ?? q.pageSize ?? 25 };
  },
  summary: async () => (await request<RepairSummary>({ method: 'GET', url: `${base}/summary` })).data,
  get: async (id: number) => (await request<RepairDetails>({ method: 'GET', url: `${base}/${id}` })).data,
  /** The number on the sticker: "25", "dv25" or "DV-0025" (404 if there is none, or it was deleted). */
  byCode: async (code: string) => (await request<RepairDetails>({ method: 'GET', url: `${base}/by-code/${encodeURIComponent(code)}` })).data,

  create: (body: CreateRepairInput) => write<RepairDetails>({ method: 'POST', url: base, data: body }),
  /** «طياري»: record + deliver a walk-in job in one request. */
  createQuick: (body: QuickRepairInput) => write<RepairDetails>({ method: 'POST', url: `${base}/quick`, data: body }),
  /** «طياري» → regular repair (تحت الصيانة, same DV code). */
  convertQuick: (id: number, body: ConvertQuickInput) => write<RepairDetails>({ method: 'POST', url: `${base}/${id}/convert-quick`, data: body }),
  updateInfo: (id: number, body: UpdateRepairInfoInput) => write<RepairDetails>({ method: 'PATCH', url: `${base}/${id}`, data: body }),
  updatePricing: (id: number, body: UpdatePricingInput) => write<RepairDetails>({ method: 'PATCH', url: `${base}/${id}/pricing`, data: body }),
  changeStatus: (id: number, body: ChangeStatusInput) => write<RepairDetails>({ method: 'PATCH', url: `${base}/${id}/status`, data: body }),

  addParts: (id: number, parts: PartLineInput[]) => write<RepairDetails>({ method: 'POST', url: `${base}/${id}/parts`, data: { parts } }),
  removePart: (id: number, lineId: number, restoreStock: boolean) =>
    write<RepairDetails>({ method: 'DELETE', url: `${base}/${id}/parts/${lineId}`, params: { restoreStock } }),

  addPayment: (id: number, body: AddPaymentInput) => write<RepairDetails>({ method: 'POST', url: `${base}/${id}/payments`, data: body }),
  updatePayment: (id: number, paymentId: number, body: UpdatePaymentInput) =>
    write<RepairDetails>({ method: 'PATCH', url: `${base}/${id}/payments/${paymentId}`, data: body }),
  deletePayment: (id: number, paymentId: number) => write<RepairDetails>({ method: 'DELETE', url: `${base}/${id}/payments/${paymentId}` }),

  remove: (id: number, opts: { restoreStock: boolean; reverseMoney: boolean }) =>
    // pick the two flags explicitly: the API rejects unknown keys, so never forward a whole object
    write<RemoveRepairResult>({ method: 'DELETE', url: `${base}/${id}`, params: { restoreStock: opts.restoreStock, reverseMoney: opts.reverseMoney } }),
};
