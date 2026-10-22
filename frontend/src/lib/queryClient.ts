import { MutationCache, QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ApiError } from '@/api/client';

/**
 * The app talks only to its own local server (127.0.0.1), never to the internet, so "no internet" must change nothing.
 * React Query's default `networkMode: 'online'` PAUSES every query and every save while the browser engine says it is offline
 * (no Wi-Fi, a cable out, a router without internet): nothing is requested, no error is shown, the screen just waits forever.
 * `'always'` turns that off: requests go out regardless, and a real failure still shows its real error.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        networkMode: 'always',
        // never retry a request the server understood and refused (4xx); one retry for a hiccup
        retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 1,
        refetchOnWindowFocus: false, staleTime: 5_000,
      },
      mutations: { networkMode: 'always' },
    },
    // one place shows every failed write (server messages are already Arabic and specific)
    mutationCache: new MutationCache({ onError: (e) => toast.error(e instanceof Error ? e.message : 'حدث خطأ غير متوقع') }),
  });
}
