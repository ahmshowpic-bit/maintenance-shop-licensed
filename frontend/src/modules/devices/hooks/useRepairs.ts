import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ApiWarning, RepairDetails, RepairListQuery } from '@shared/types/repairs';
import { toast } from 'sonner';
import { inventoryApi } from '@/api/inventory';
import { repairsApi, type Written } from '@/api/repairs';
import { formatEgp } from '@/lib/money';

export const repairKeys = {
  all: ['repairs'] as const,
  list: (q: RepairListQuery) => ['repairs', 'list', q] as const,
  summary: ['repairs', 'summary'] as const,
  detail: (id: number) => ['repairs', 'detail', id] as const,
  quickSummary: (from: string, to: string) => ['repairs', 'quick-summary', from, to] as const,
};

export const useRepairList = (q: RepairListQuery) =>
  useQuery({ queryKey: repairKeys.list(q), queryFn: () => repairsApi.list(q), placeholderData: keepPreviousData });
/** «طياري» count / sales for a day range (the counter next to the page title). Refreshes with every repairs write. */
export const useQuickSummary = (from: string, to: string) =>
  useQuery({ queryKey: repairKeys.quickSummary(from, to), queryFn: () => repairsApi.quickSummary(from, to) });
export const useRepairSummary = () => useQuery({ queryKey: repairKeys.summary, queryFn: repairsApi.summary });
export const useRepair = (id: number | null) =>
  useQuery({ queryKey: repairKeys.detail(id ?? 0), queryFn: () => repairsApi.get(id as number), enabled: id !== null });

/**
 * The server sends {code, amount, message}; the message is for logs. The UI words the notice itself so money is formatted
 * exactly like everywhere else on screen (Latin digits, "ج.م").
 */
export function warningText(w: ApiWarning): string {
  if (w.amount === undefined) return w.message;
  switch (w.code) {
    case 'DELIVERED_WITH_BALANCE': return `تم التسليم ويتبقى على العميل ${formatEgp(w.amount)}`;
    case 'PROFIT_NEGATIVE': return `رصيد الأرباح أصبح سالباً (${formatEgp(w.amount)}) لأن جزءاً منه سُحب سابقاً`;
    case 'CAPITAL_NEGATIVE': return `رأس المال أصبح سالباً (${formatEgp(w.amount)})`;
    default: return w.message;
  }
}
export function notifyWarnings(warnings: ApiWarning[]): void {
  for (const w of warnings) toast.warning(warningText(w), { duration: 9000 });
}

/**
 * Every write: show the server's notices, put the fresh details straight into the cache (no flicker),
 * then refresh lists/summary and the inventory (stock changed). Errors are toasted once by the QueryClient (main.tsx).
 */
function useWrite<V, D>(fn: (v: V) => Promise<Written<D>>, opts: { detailOf?: (r: D, v: V) => RepairDetails | null; onSuccess?: (r: Written<D>, v: V) => void } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, v) => {
      notifyWarnings(r.warnings);
      const d = opts.detailOf?.(r.data, v);
      if (d) qc.setQueryData(repairKeys.detail(d.repair.id), d);
      // caller first (e.g. delete: drop the deleted repair's cache and close its dialog) so the refresh below
      // never tries to reload something that no longer exists
      opts.onSuccess?.(r, v);
      void qc.invalidateQueries({ queryKey: repairKeys.all });
      void qc.invalidateQueries({ queryKey: ['inventory'] });
    },
  });
}
const asDetails = (d: RepairDetails) => d;

export const useCreateRepair = (onSuccess?: (d: RepairDetails) => void) =>
  useWrite(repairsApi.create, { detailOf: asDetails, onSuccess: (r) => onSuccess?.(r.data) });

export const useCreateQuick = (onSuccess?: (d: RepairDetails) => void) =>
  useWrite(repairsApi.createQuick, { detailOf: asDetails, onSuccess: (r) => onSuccess?.(r.data) });
export const useConvertQuick = (id: number, onSuccess?: (d: RepairDetails) => void) =>
  useWrite((v: Parameters<typeof repairsApi.convertQuick>[1]) => repairsApi.convertQuick(id, v), { detailOf: asDetails, onSuccess: (r) => onSuccess?.(r.data) });

export function useRepairActions(id: number) {
  const opt = { detailOf: asDetails };
  return {
    changeStatus: useWrite((v: Parameters<typeof repairsApi.changeStatus>[1]) => repairsApi.changeStatus(id, v), opt),
    updateInfo: useWrite((v: Parameters<typeof repairsApi.updateInfo>[1]) => repairsApi.updateInfo(id, v), opt),
    updatePricing: useWrite((v: Parameters<typeof repairsApi.updatePricing>[1]) => repairsApi.updatePricing(id, v), opt),
    addParts: useWrite((v: Parameters<typeof repairsApi.addParts>[1]) => repairsApi.addParts(id, v), opt),
    removePart: useWrite((v: { lineId: number; restoreStock: boolean }) => repairsApi.removePart(id, v.lineId, v.restoreStock), opt),
    addPayment: useWrite((v: Parameters<typeof repairsApi.addPayment>[1]) => repairsApi.addPayment(id, v), opt),
    updatePayment: useWrite((v: { paymentId: number; body: Parameters<typeof repairsApi.updatePayment>[2] }) => repairsApi.updatePayment(id, v.paymentId, v.body), opt),
    deletePayment: useWrite((paymentId: number) => repairsApi.deletePayment(id, paymentId), opt),
  };
}

export function useDeleteRepair(onSuccess?: () => void) {
  const qc = useQueryClient();
  return useWrite((v: { id: number; restoreStock: boolean; reverseMoney: boolean }) => repairsApi.remove(v.id, { restoreStock: v.restoreStock, reverseMoney: v.reverseMoney }), {
    onSuccess: (_r, v) => { qc.removeQueries({ queryKey: repairKeys.detail(v.id) }); onSuccess?.(); },
  });
}

// ---- part picker ------------------------------------------------------------------------------------
export const useItemSearch = (q: string, categoryId: number | null) =>
  useQuery({
    queryKey: ['inventory', 'search', q, categoryId],
    queryFn: () => inventoryApi.searchItems({ q, ...(categoryId ? { categoryId } : {}), limit: 30 }),
    placeholderData: keepPreviousData,
  });
export const useCategories = () => useQuery({ queryKey: ['inventory', 'categories'], queryFn: inventoryApi.categories, staleTime: 5 * 60_000 });
