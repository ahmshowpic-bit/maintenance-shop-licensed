/**
 * Where the local API lives. In the packaged app Electron's preload exposes window.shopRuntime = { apiBaseUrl, apiToken }
 * (random port + random session token generated at every launch). In development (plain browser) the values come
 * from Vite env vars, defaulting to `npm run dev:api`.
 */
export interface ShopRuntime { apiBaseUrl: string; apiToken: string }
declare global { interface Window { shopRuntime?: ShopRuntime } }

export function getRuntime(): ShopRuntime {
  if (window.shopRuntime) return window.shopRuntime;
  return {
    apiBaseUrl: import.meta.env.VITE_API_URL ?? 'http://127.0.0.1:4000/api',
    apiToken: import.meta.env.VITE_API_TOKEN ?? 'dev-session-token-0123456789',
  };
}
