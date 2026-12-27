import '@fontsource-variable/cairo';
import './styles/index.css';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Toaster } from 'sonner';
import { App } from './App';
import { createQueryClient } from './lib/queryClient';
import { installUnhandledRejectionReporter } from './lib/unhandledRejection';
import { syncApi } from './api/sync';

installUnhandledRejectionReporter((message) => syncApi.reportRendererRejection(message));

const queryClient = createQueryClient();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      <Toaster dir="rtl" position="top-center" richColors closeButton />
    </QueryClientProvider>
  </StrictMode>,
);
