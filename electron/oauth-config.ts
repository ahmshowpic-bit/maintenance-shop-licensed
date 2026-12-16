/** Public Desktop OAuth client id (not a secret). The client SECRET is never in the repo: build-main.mjs injects it at build time. */
export const GOOGLE_CLIENT_ID = '953089120698-carmvg5mc3t4vv99fclva7j6lcke82118.apps.googleusercontent.com';
declare const __GOOGLE_OAUTH_CLIENT_SECRET__: string | undefined;
export const GOOGLE_CLIENT_SECRET: string = typeof __GOOGLE_OAUTH_CLIENT_SECRET__ === 'string' ? __GOOGLE_OAUTH_CLIENT_SECRET__ : '';

/**
 * Startup-log note about the injected secret's SHAPE (a pasted Client ID once shipped as 0.5.156/157 and only
 * failed at connect time). Never returns the secret itself - only fixed text and its length.
 */
export function googleSecretNote(): string {
  const s = GOOGLE_CLIENT_SECRET;
  if (!s) return '';
  if (s.endsWith('.apps.googleusercontent.com')) return ' - WARNING: the injected value looks like the CLIENT ID, not the client secret';
  if (!s.startsWith('GOCSPX-') || s.length < 30 || s.length > 45) return ` - WARNING: unusual secret shape (${s.length} chars)`;
  return '';
}
