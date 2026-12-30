import { MutationCache, QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ApiError } from '@/api/client';
import { userErrorText } from '@/lib/userError';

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
    // One place shows every failed write — except a mutation that reports its own failure
    // (its onError, or an inline message), which would otherwise toast the same error twice.
    // The toast id is the message itself, so repeated failures replace one notice, not stack.
    mutationCache: new MutationCache({
      onError: (e, _variables, _context, mutation) => {
        if (mutation.options.onError) return;
        // The program has not answered anything yet: it is opening its own database, not refusing to serve. Nothing is
        // shown for it — the screen keeps its loading state and the request has already waited for the service.
        if (e instanceof ApiError && e.serviceStarting) return;
        const text = userErrorText(e);
        toast.error(text, { id: `mutation-error:${text}` });
      },
    }),
  });
}
