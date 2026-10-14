import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CustomerListQuery } from '@shared/types/parties';
import { customersApi } from '@/api/customers';
import { repairsApi } from '@/api/repairs';

export const custKeys = {
  all: ['customers'] as const,
  list: (q: CustomerListQuery) => ['customers', 'list', q] as const,
  summary: ['customers', 'summary'] as const,
  repairs: (id: number) => ['customers', 'repairs', id] as const,
};

export const useCustomerList = (q: CustomerListQuery) =>
  useQuery({ queryKey: custKeys.list(q), queryFn: () => customersApi.list(q), placeholderData: keepPreviousData });
export const useCustomerSummary = () => useQuery({ queryKey: custKeys.summary, queryFn: customersApi.summary });
export const useCustomerRepairs = (id: number | null) =>
  useQuery({ queryKey: custKeys.repairs(id ?? 0), queryFn: () => repairsApi.list({ customerId: id as number, pageSize: 100 }), enabled: id !== null });

/** Writes refresh the customers cache and the repairs lists (they show the customer's name/phone). */
export function useCustomerWrite<V, R>(fn: (v: V) => Promise<R>, onSuccess?: (r: R, v: V) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, v) => {
      onSuccess?.(r, v);
      void qc.invalidateQueries({ queryKey: custKeys.all });
      void qc.invalidateQueries({ queryKey: ['repairs'] });
    },
  });
}
