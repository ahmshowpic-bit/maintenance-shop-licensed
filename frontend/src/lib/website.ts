/** The owner's site: updates and other programs. Keep in step with WEBSITE_URL in electron/main.ts (which is the address the desktop app really opens). */
export const WEBSITE_URL = 'https://ahmshowpic-bit.github.io/AHMED-STORE/';

/** In the desktop app the main process opens the site in the default browser; in a plain browser (development) a new tab does the same. */
export async function openWebsite(): Promise<void> {
  if (window.shopShell) return window.shopShell.openWebsite();
  window.open(WEBSITE_URL, '_blank', 'noopener,noreferrer');
}
