import '@fontsource-variable/cairo';
import './styles/index.css';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster, toast } from 'sonner';
import { ApiError } from './api/client';
import { App } from './App';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // never retry a request the server understood and refused (4xx); one retry for a hiccup
      retry: (n, e) => !(e instanceof ApiError && e.status >= 400 && e.status < 500) && n < 1,
      refetchOnWindowFocus: false, staleTime: 5_000,
    },
  },
  // one place shows every failed write (server messages are already Arabic and specific)
  mutationCache: new MutationCache({ onError: (e) => toast.error(e instanceof Error ? e.message : 'حدث خطأ غير متوقع') }),
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      <Toaster dir="rtl" position="top-center" richColors closeButton />
    </QueryClientProvider>
  </StrictMode>,
);
