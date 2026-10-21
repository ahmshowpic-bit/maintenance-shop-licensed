import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LedgerQuery } from '@shared/types/treasury';
import { reportsApi } from '@/api/reports';
import { treasuryApi, type LedgerSide } from '@/api/treasury';
import { cairoDay } from '../lib/range';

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
export const useProfitEarned = (from: string, to: string, enabled = true) =>
  useQuery({ queryKey: ['reports', 'profit-earned', from, to], queryFn: async () => (await reportsApi.summary('custom', from, to)).treasury.profit.earned, refetchOnMount: 'always', enabled });

/** The Cairo day of the very first profit entry (null until there is one): the oldest month a comparison can point at. */
export function useFirstProfitDay(): string | null {
  const head = useQuery({ queryKey: [...trKeys.all, 'profit-count'], queryFn: () => treasuryApi.ledger('profit', { page: 1, pageSize: 1 }), refetchOnMount: 'always' });
  const total = head.data?.total ?? 0;
  const oldest = useQuery({ queryKey: [...trKeys.all, 'profit-first', total], enabled: total > 0, queryFn: () => treasuryApi.ledger('profit', { page: total, pageSize: 1 }) });
  const at = oldest.data?.rows[0]?.createdAt;
  return at ? cairoDay(Date.parse(at)) : null;
}
