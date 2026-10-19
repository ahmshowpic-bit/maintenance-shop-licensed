import { formatEgp, type Piastres } from './money';

/**
 * WhatsApp "click to chat" links. Nothing is ever sent by the program: the link opens WhatsApp on the customer's own
 * conversation with the text already typed, and the owner presses WhatsApp's send button himself (after editing if he wants).
 */

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const digitsOf = (s: string): string => s.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/\D/g, '');

/** A phone as stored ("01145194588", "+20 114 519 4588", "٠١١٤…") → WhatsApp's international form ("201145194588"), or null when it can't be one. */
export function waNumber(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let d = digitsOf(phone);
  if (d.startsWith('00')) d = d.slice(2);
  else if (/^01[0125]\d{8}$/.test(d)) d = `20${d.slice(1)}`;       // Egyptian mobile written locally
  else if (/^1[0125]\d{8}$/.test(d)) d = `20${d}`;                  // the same without the leading zero
  return /^[1-9]\d{9,14}$/.test(d) ? d : null;
}

export interface ReadyMessageInput { name: string; device: string | null; total: Piastres; remaining: Piastres; shopName: string; shopPhone: string }

/** The friendly «your device is ready» message; the money line depends on what is actually owed. */
export function readyMessage(i: ReadyMessageInput): string {
  const device = i.device?.trim();
  const lines = [
    `السلام عليكم ${i.name} 👋`,
    `جهازك${device ? ` ${device}` : ''} جاهز للاستلام ✅`,
  ];
  if (i.remaining > 0) lines.push(`المطلوب: ${formatEgp(i.remaining)}`);
  else if (i.total > 0) lines.push('الحساب مسدّد بالكامل');
  if (i.shopPhone.trim()) lines.push(`للاستفسار: ${i.shopPhone.trim()}`);
  lines.push(`شكراً لثقتك${i.shopName.trim() ? ` — ${i.shopName.trim()}` : ''}`);
  return lines.join('\n');
}

export function waLink(phone: string | null | undefined, text: string): string | null {
  const n = waNumber(phone);
  return n ? `https://wa.me/${n}?text=${encodeURIComponent(text)}` : null;
}

/** In the desktop app the main process hands wa.me links to the system (it blocks every other window.open); in a browser it opens a tab. */
export function openWhatsApp(url: string): void { window.open(url, '_blank', 'noopener'); }
