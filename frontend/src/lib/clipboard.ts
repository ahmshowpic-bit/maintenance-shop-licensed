/**
 * Copies text to the clipboard. Inside Electron the app denies every browser permission on purpose, and that includes
 * navigator.clipboard, which then rejects. So: try the modern API first, and fall back to a hidden textarea +
 * execCommand('copy'), which needs no permission. Resolves false (never throws) when both fail.
 */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* denied: use the fallback */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { return document.execCommand('copy'); } catch { return false; } finally { ta.remove(); }
}

/** Reads plain text from the clipboard (the paste button). In the desktop app the main process does it; in a browser the normal API. Resolves null when it can't. */
export async function pasteText(): Promise<string | null> {
  try {
    if (window.shopShell?.readClipboardText) return await window.shopShell.readClipboardText();
    return await navigator.clipboard.readText();
  } catch { return null; }
}
