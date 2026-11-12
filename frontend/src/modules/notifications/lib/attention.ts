/** Taskbar badge + Windows notification (desktop app only; in a browser this does nothing). The page draws the red number itself and hands it over as a tiny PNG. */
export interface AttentionNotice { title: string; body: string; silent: boolean }

function badgePng(n: number): string | null {
  try {
    const c = document.createElement('canvas');
    c.width = 32; c.height = 32;
    const g = c.getContext('2d');
    if (!g) return null;
    g.fillStyle = '#d6403a';
    g.beginPath(); g.arc(16, 16, 15, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#ffffff';
    g.font = 'bold 20px sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(n > 9 ? '9+' : String(n), 16, 17);
    return c.toDataURL('image/png');
  } catch { return null; }
}

/** `count` = cards that need attention (0 clears the badge). `notice` = show a Windows notification (only while the app is in the background; the main process decides). */
export function reportAttention(count: number, notice: AttentionNotice | null): void {
  const shell = window.shopShell;
  if (!shell?.setAttention) return;
  shell.setAttention({ count, badge: count > 0 ? badgePng(count) : null, notify: notice }).catch(() => undefined);
}
