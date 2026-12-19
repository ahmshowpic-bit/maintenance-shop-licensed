import { MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { fetchAllShortages } from '@/api/inventory';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/input';
import { waNumber } from '@/lib/whatsapp';
import { useSettings } from '@/modules/settings/hooks/useSettings';
import { useCategories } from '../hooks/useInventory';
import { buildShortagesHtml, groupShortages, shortagesFileName, shortagesWhatsAppText } from '../lib/shortagesReport';
import { userErrorText } from '@/lib/userError';
import { LockedFeature } from '@/modules/license/components/FeatureLocked';
import { useFeature } from '@/modules/license/hooks/useLicense';

const PHONE_KEY = 'ms.reportWhatsAppPhone';   // the same remembered number as the monthly report
const remembered = (): string => { try { return window.localStorage.getItem(PHONE_KEY) ?? ''; } catch { return ''; } };

/** Same flow as the monthly report: optional number, PDF saved + copied, WhatsApp opens with a short message, the owner presses Ctrl+V and send. */
export function SendShortagesDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const shortagesAllowed = useFeature('shortages');
  const [phone, setPhone] = useState(remembered);
  const [busy, setBusy] = useState(false);
  const [showError, setShowError] = useState(false);
  const settings = useSettings();
  const cats = useCategories();
  const typed = phone.trim() !== '';
  const number = waNumber(phone);
  const invalid = typed && number === null;

  const send = async () => {
    if (busy) return;
    if (invalid) { setShowError(true); return; }
    if (!window.shopShell) { toast.error('الإرسال عبر واتساب متاح في نسخة سطح المكتب فقط.'); return; }
    setBusy(true);
    try {
      const shop = { name: settings.data?.shopName ?? '', phone: settings.data?.shopPhone ?? '', address: settings.data?.shopAddress ?? '' };
      const groups = groupShortages(await fetchAllShortages(), cats.data ?? []);
      if (groups.length === 0) { toast.success('لا توجد نواقص في المخزون الآن.'); onOpenChange(false); return; }
      const now = new Date();
      const r = await window.shopShell.sendReportWhatsApp(buildShortagesHtml(groups, shop, now), shortagesFileName(now), number, shortagesWhatsAppText(groups, shop.name));
      try { if (typed) window.localStorage.setItem(PHONE_KEY, phone.trim()); } catch { /* remembering the number is a convenience only */ }
      toast.success(r.copied ? 'نُسخ الملف: افتح المحادثة واضغط Ctrl+V ثم إرسال.' : 'حُفظ الملف وفُتح موقعه: اسحبه إلى محادثة واتساب.', { duration: 9000 });
      onOpenChange(false);
    } catch (e) {
      toast.error(userErrorText(e, 'تعذّر إرسال تقرير النواقص'));
    } finally { setBusy(false); }
  };

  return (
    <DialogShell
      open={open} onOpenChange={onOpenChange} size="md"
      title={<span className="flex items-center gap-2"><MessageCircle size={18} aria-hidden="true" />إرسال تقرير النواقص على واتساب</span>}
      description="النافد والمنخفض مقسّم حسب التصنيف (شاشات، فلاتات، بطاريات…)"
      footer={shortagesAllowed === false ? (
        <Button variant="outline" onClick={() => onOpenChange(false)}>إغلاق</Button>
      ) : (<>
        <Button onClick={() => void send()} disabled={busy}>{busy ? 'جارٍ تجهيز التقرير…' : 'تجهيز وإرسال'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>)}
    >
      {shortagesAllowed === false ? (
        <LockedFeature feature="shortages">
          <div className="space-y-4" aria-hidden="true">
            <div className="h-10 rounded-lg bg-background" />
            <div className="h-20 rounded-lg bg-background" />
          </div>
        </LockedFeature>
      ) : (<>
      <form className="space-y-4" noValidate onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <Field label="رقم واتساب (اختياري)" htmlFor="sh-phone" error={showError && invalid ? 'الرقم غير صالح' : undefined} hint="اتركه فارغًا إذا أردت اختيار المحادثة بنفسك">
          <Input id="sh-phone" autoFocus dir="ltr" inputMode="tel" className="text-right" placeholder="01xxxxxxxxx" aria-invalid={showError && invalid} value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <ol className="list-decimal space-y-1 rounded-lg bg-info-soft px-6 py-3 text-sm text-info">
          <li>بنحفظ التقرير PDF في «المستندات ← تقارير FixManager».</li>
          <li>بنفتح واتساب والرسالة جاهزة.</li>
          <li>اضغط <b dir="ltr">Ctrl+V</b> في المحادثة لإضافة الملف، ثم إرسال.</li>
        </ol>
      </form>
      </>)}
    </DialogShell>
  );
}
