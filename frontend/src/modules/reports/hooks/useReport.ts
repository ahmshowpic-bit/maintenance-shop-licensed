import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { PeriodKind } from '@shared/types/reports';
import { reportsApi } from '@/api/reports';

export const useReport = (period: PeriodKind, from: string | null, to: string | null) =>
  useQuery({
    queryKey: ['reports', period, from, to], queryFn: () => reportsApi.summary(period, from ?? undefined, to ?? undefined),
    enabled: period !== 'custom' || (!!from && !!to && to >= from), placeholderData: keepPreviousData, refetchOnMount: 'always',
  });
