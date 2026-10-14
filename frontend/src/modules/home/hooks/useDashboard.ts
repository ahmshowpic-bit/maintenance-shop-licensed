import { useQuery } from '@tanstack/react-query';
import { reportsApi } from '@/api/reports';

/** Always fresh when the page opens (the owner comes back to it after working elsewhere). */
export const useDashboard = () => useQuery({ queryKey: ['dashboard'], queryFn: reportsApi.dashboard, refetchOnMount: 'always', refetchInterval: 60_000 });
