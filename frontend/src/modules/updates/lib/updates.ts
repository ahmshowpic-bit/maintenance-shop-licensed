/** What the main process reports when a newer version is published on the store (see electron/update-check.ts). */
export type AppUpdate = { version: string; notes: string; publishedAt: string | null };

const SEEN_KEY = 'update.seenVersion';

/** The version whose popup was already shown (so the popup appears once per new version; the sidebar button stays until the app is updated). */
export function seenUpdate(): string | null {
  try { return window.localStorage.getItem(SEEN_KEY); } catch { return null; }
}
export function markUpdateSeen(version: string): void {
  try { window.localStorage.setItem(SEEN_KEY, version); } catch { /* storage unavailable: the popup may show again next launch */ }
}

/** Release text → short plain lines for the "what's new" list: bullets and light markdown stripped, headings dropped, capped. */
export function parseNotes(body: string, max = 12): string[] {
  return body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '' && !l.startsWith('#'))
    .map((l) => l.replace(/^[-*•+]\s+/, '').replace(/^\d+[.)]\s+/, '').replace(/\*\*|__|`/g, '').trim())
    .filter((l) => l !== '')
    .slice(0, max);
}
