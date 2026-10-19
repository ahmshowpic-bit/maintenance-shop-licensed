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

export interface ReminderMessageInput { name: string; remaining: Piastres; repairsCount: number; shopName: string; shopPhone: string }

/** The friendly reminder about what a customer still owes. With more than one repair it states the total and how many repairs it covers. */
export function reminderMessage(i: ReminderMessageInput): string {
  const lines = [`السلام عليكم ${i.name} 👋`];
  lines.push(i.repairsCount > 1
    ? `بنفكّرك بلطف إن إجمالي المتبقي على حسابك ${formatEgp(i.remaining)} من ${i.repairsCount} عمليات صيانة`
    : `بنفكّرك بلطف إن فيه مبلغ متبقي ${formatEgp(i.remaining)} على حسابك`);
  lines.push('وقت ما يناسبك تنوّرنا 🌷');
  if (i.shopPhone.trim()) lines.push(`للاستفسار: ${i.shopPhone.trim()}`);
  lines.push(`شكراً لثقتك${i.shopName.trim() ? ` — ${i.shopName.trim()}` : ''}`);
  return lines.join('\n');
}

export function waLink(phone: string | null | undefined, text: string): string | null {
  const n = waNumber(phone);
  // web.whatsapp.com/send goes straight to the chat of a logged-in WhatsApp Web; wa.me would stop on a download/landing page first
  return n ? `https://web.whatsapp.com/send?phone=${n}&text=${encodeURIComponent(text)}` : null;
}

declare global { interface Window { shopShell?: { openWhatsApp(phone: string, text: string): Promise<'app' | 'web'> } } }

/**
 * Open the customer's chat with the message typed. In the desktop app the main process picks the WhatsApp desktop app when it is
 * installed, else WhatsApp Web; outside it (dev in a browser) a WhatsApp Web tab opens. Resolves with the route used.
 */
export async function sendWhatsApp(phone: string | null | undefined, text: string): Promise<'app' | 'web'> {
  const number = waNumber(phone);
  if (!number) throw new Error('رقم هاتف غير صالح');
  if (window.shopShell) return window.shopShell.openWhatsApp(number, text);
  window.open(waLink(number, text) as string, '_blank', 'noopener');
  return 'web';
}
