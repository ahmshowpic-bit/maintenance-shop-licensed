/** Public Desktop OAuth client id (not a secret). The client SECRET is never in the repo: build-main.mjs injects it at build time. */
export const GOOGLE_CLIENT_ID = '475119961159-fnbo20ek1i3i8k2pf45fc822m2emf747.apps.googleusercontent.com';
declare const __GOOGLE_OAUTH_CLIENT_SECRET__: string | undefined;
export const GOOGLE_CLIENT_SECRET: string = typeof __GOOGLE_OAUTH_CLIENT_SECRET__ === 'string' ? __GOOGLE_OAUTH_CLIENT_SECRET__ : '';
