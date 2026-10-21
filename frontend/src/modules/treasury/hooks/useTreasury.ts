import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LedgerQuery } from '@shared/types/treasury';
import { reportsApi } from '@/api/reports';
import { treasuryApi, type LedgerSide } from '@/api/treasury';

export const trKeys = {
  all: ['treasury'] as const,
  summary: ['treasury', 'summary'] as const,
  ledger: (side: LedgerSide, q: LedgerQuery) => ['treasury', 'ledger', side, q] as const,
};

export const useTreasurySummary = () => useQuery({ queryKey: trKeys.summary, queryFn: treasuryApi.summary, refetchOnMount: 'always' });
export const useLedger = (side: LedgerSide, q: LedgerQuery) =>
  useQuery({ queryKey: trKeys.ledger(side, q), queryFn: () => treasuryApi.ledger(side, q), placeholderData: keepPreviousData, refetchOnMount: 'always' });

/** Both ledgers are linked (a transfer touches both), so every write refreshes the whole treasury cache. */
export function useTreasuryWrite<V, R>(fn: (v: V) => Promise<R>, onSuccess?: (r: R, v: V) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r, v) => { onSuccess?.(r, v); void qc.invalidateQueries({ queryKey: trKeys.all }); },
  });
}

/** Profit earned over a span of Cairo days (inclusive), from the same report the Reports screen uses, so the two never disagree. */
export const useProfitEarned = (from: string, to: string) =>
  useQuery({ queryKey: ['reports', 'profit-earned', from, to], queryFn: async () => (await reportsApi.summary('custom', from, to)).treasury.profit.earned, refetchOnMount: 'always' });
