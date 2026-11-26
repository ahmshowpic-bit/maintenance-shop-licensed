import { useQuery } from '@tanstack/react-query';
import { reportsApi } from '@/api/reports';

/** Under the 'treasury' key so every treasury, stock and supplier change that refreshes the ledgers refreshes this too. */
export const useCapitalFacts = () => useQuery({ queryKey: ['treasury', 'capital-facts'], queryFn: () => reportsApi.capitalFacts(), refetchOnMount: 'always' });
