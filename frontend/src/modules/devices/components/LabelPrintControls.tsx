import { Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/input';
import { getAutoPrintLabel, getLabelOptions, getLabelPrinter, LABEL_LAYOUTS, LABEL_MAX_MM, LABEL_MIN_MM, LABEL_SIZE_PRESETS, printDeviceLabel, setAutoPrintLabel, setLabelOptions, setLabelPrinter, type LabelLayout } from '@/lib/deviceLabel';
import { userErrorText } from '@/lib/userError';

type Printer = { name: string; displayName: string; isDefault: boolean };

/** Print the device sticker (number big; the size and layout are chosen below and remembered). Shared by the «device received» dialog and the repair details. */
export async function printStickerWithToast(code: string, caption?: string | null, customer?: string | null): Promise<void> {
  try { await printDeviceLabel(code, caption, customer); toast.success(`أُرسل ملصق ${code} إلى الطابعة.`); }
  catch (e) { toast.error(userErrorText(e, 'تعذّرت طباعة الملصق')); }
}

/** Printers installed on this PC (desktop app only; [] in a plain browser). */
function usePrinters(): Printer[] {
  const [list, setList] = useState<Printer[]>([]);
  useEffect(() => {
    let alive = true;
    window.shopShell?.listLabelPrinters?.().then((l) => { if (alive) setList(l); }).catch(() => { /* no list: the default printer is used */ });
    return () => { alive = false; };
  }, []);
  return list;
}

/** Full controls: the print button, which printer, and «print automatically when a device is received». */
export function LabelPrintControls({ code, caption, customer }: { code: string; caption?: string | null; customer?: string | null }) {
  const printers = usePrinters();
  const [printer, setPrinter] = useState<string>(() => getLabelPrinter() ?? '');
  const [auto, setAuto] = useState<boolean>(() => getAutoPrintLabel());
  const [opts, setOpts] = useState(() => getLabelOptions());
  const [busy, setBusy] = useState(false);
  const change = (o: Partial<typeof opts>) => { setLabelOptions(o); setOpts(getLabelOptions()); };
  const preset = LABEL_SIZE_PRESETS.find((p) => p.widthMm === opts.widthMm && p.heightMm === opts.heightMm)?.id ?? 'custom';
  const print = async () => { setBusy(true); try { await printStickerWithToast(code, caption, customer); } finally { setBusy(false); } };
  return (
    <div className="space-y-3 rounded-lg border border-border bg-background px-4 py-3 text-start">
      <div className="flex items-center gap-2">
        <Button variant="soft" onClick={print} disabled={busy}><Printer size={16} />{busy ? 'بيطبع…' : 'طباعة ملصق الرقم'}</Button>
        <span className="text-xs text-muted">ملصق {opts.widthMm / 10} × {opts.heightMm / 10} سم</span>
      </div>
      {printers.length > 0 && (
        <label className="flex items-center gap-2 text-sm">
          <span className="shrink-0 font-semibold">الطابعة</span>
          <Select value={printer} onChange={(e) => { setPrinter(e.target.value); setLabelPrinter(e.target.value || null); }}>
            <option value="">الطابعة الافتراضية على هذا الجهاز</option>
            {printers.map((p) => <option key={p.name} value={p.name}>{p.displayName}</option>)}
          </Select>
        </label>
      )}
      <label className="flex items-center gap-2 text-sm">
        <span className="shrink-0 font-semibold">مقاس الملصق</span>
        <Select value={preset} onChange={(e) => { const p = LABEL_SIZE_PRESETS.find((x) => x.id === e.target.value); if (p) change({ widthMm: p.widthMm, heightMm: p.heightMm }); }}>
          {LABEL_SIZE_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          <option value="custom">مقاس آخر (بالمليمتر)</option>
        </Select>
      </label>
      {preset === 'custom' && (
        <div className="flex items-center gap-2 text-sm">
          <span className="shrink-0 font-semibold">العرض × الارتفاع (مم)</span>
          <Input type="number" inputMode="numeric" min={LABEL_MIN_MM} max={LABEL_MAX_MM} value={opts.widthMm} onChange={(e) => change({ widthMm: Number(e.target.value) })} />
          <span>×</span>
          <Input type="number" inputMode="numeric" min={LABEL_MIN_MM} max={LABEL_MAX_MM} value={opts.heightMm} onChange={(e) => change({ heightMm: Number(e.target.value) })} />
        </div>
      )}
      <label className="flex items-center gap-2 text-sm">
        <span className="shrink-0 font-semibold">شكل الملصق</span>
        <Select value={opts.layout} onChange={(e) => change({ layout: e.target.value as LabelLayout })}>
          {LABEL_LAYOUTS.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </Select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-primary" checked={opts.showCustomer} onChange={(e) => change({ showCustomer: e.target.checked })} />
        اطبع اسم العميل تحت الرقم
      </label>
      <p className="text-xs text-muted">إذا طُبع الملصق على ملصقين: قلّل الارتفاع (مثلًا 3.8 × 1.2 سم) أو اختر «صف واحد»، ثم اطبع مرة أخرى.</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-primary" checked={auto} onChange={(e) => { setAuto(e.target.checked); setAutoPrintLabel(e.target.checked); }} />
        اطبع الملصق تلقائياً أول ما أستلم جهاز
      </label>
    </div>
  );
}
