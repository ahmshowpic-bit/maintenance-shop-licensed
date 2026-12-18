import type { ReportSummary } from '@shared/types/reports';
import { MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { waNumber } from '@/lib/whatsapp';
import { buildReportHtml, reportFileName, reportWhatsAppText, type ReportShop } from '../lib/reportHtml';
import { userErrorText } from '@/lib/userError';

const PHONE_KEY = 'ms.reportWhatsAppPhone';
const remembered = (): string => { try { return window.localStorage.getItem(PHONE_KEY) ?? ''; } catch { return ''; } };

/**
 * Send the report on WhatsApp. The number is optional (empty = WhatsApp opens and the owner picks the chat). The program never sends
 * anything by itself: it saves the PDF, puts the file on the clipboard and opens the chat with a short message typed; the owner presses
 * Ctrl+V (attach) and send.
 */
export function SendReportDialog({ open, onOpenChange, report, shop }: { open: boolean; onOpenChange: (o: boolean) => void; report: ReportSummary; shop: ReportShop }) {
  const [phone, setPhone] = useState(remembered);
  const [busy, setBusy] = useState(false);
  const [showError, setShowError] = useState(false);
  const typed = phone.trim() !== '';
  const number = waNumber(phone);
  const invalid = typed && number === null;

  const send = async () => {
    if (busy) return;
    if (invalid) { setShowError(true); return; }
    if (!window.shopShell) { toast.error('الإرسال عبر واتساب متاح في نسخة سطح المكتب فقط.'); return; }
    setBusy(true);
    try {
      const r = await window.shopShell.sendReportWhatsApp(buildReportHtml(report, shop), reportFileName(report), number, reportWhatsAppText(report, shop.name));
      try { if (typed) window.localStorage.setItem(PHONE_KEY, phone.trim()); } catch { /* remembering the number is a convenience only */ }
      toast.success(r.copied ? 'نُسخ الملف: افتح المحادثة واضغط Ctrl+V ثم إرسال.' : 'حُفظ الملف وفُتح موقعه: اسحبه إلى محادثة واتساب.', { duration: 9000 });
      onOpenChange(false);
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر إرسال التقرير'));
    } finally { setBusy(false); }
  };

  return (
    <DialogShell
      open={open} onOpenChange={onOpenChange} size="md"
      title={<span className="flex items-center gap-2"><MessageCircle size={18} aria-hidden="true" />إرسال التقرير على واتساب</span>}
      description="سيُجهّز ملف PDF ويُفتح واتساب والرسالة مكتوبة"
      footer={<>
        <Button onClick={() => void send()} disabled={busy}>{busy ? 'جارٍ تجهيز التقرير…' : 'تجهيز وإرسال'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}
    >
      <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Field label="رقم واتساب (اختياري)" htmlFor="rp-phone" error={showError && invalid ? 'الرقم غير صالح' : undefined} hint="اتركه فارغًا إذا أردت اختيار المحادثة بنفسك">
          <Input id="rp-phone" autoFocus dir="ltr" inputMode="tel" className="text-right" placeholder="01xxxxxxxxx" aria-invalid={showError && invalid} value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <ol className="list-decimal space-y-1 rounded-lg bg-info-soft px-6 py-3 text-sm text-info">
          <li>بنحفظ التقرير PDF في «المستندات ← تقارير FixManager».</li>
          <li>بنفتح واتساب والرسالة جاهزة.</li>
          <li>اضغط <b dir="ltr">Ctrl+V</b> في المحادثة لإضافة الملف، ثم إرسال.</li>
        </ol>
      </form>
    </DialogShell>
  );
}
