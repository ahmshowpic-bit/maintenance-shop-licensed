import { Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/input';
import { getAutoPrintLabel, getLabelPrinter, printDeviceLabel, setAutoPrintLabel, setLabelPrinter } from '@/lib/deviceLabel';

type Printer = { name: string; displayName: string; isDefault: boolean };

/** Print the device sticker (number big on a 3.8 × 2.5 cm label). Shared by the «device received» dialog and the repair details. */
export async function printStickerWithToast(code: string, caption?: string | null): Promise<void> {
  try { await printDeviceLabel(code, caption); toast.success(`اتبعت ملصق ${code} للطابعة`); }
  catch (e) { toast.error(e instanceof Error ? e.message : 'تعذّرت طباعة الملصق'); }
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
export function LabelPrintControls({ code, caption }: { code: string; caption?: string | null }) {
  const printers = usePrinters();
  const [printer, setPrinter] = useState<string>(() => getLabelPrinter() ?? '');
  const [auto, setAuto] = useState<boolean>(() => getAutoPrintLabel());
  const [busy, setBusy] = useState(false);
  const print = async () => { setBusy(true); try { await printStickerWithToast(code, caption); } finally { setBusy(false); } };
  return (
    <div className="space-y-3 rounded-lg border border-border bg-background px-4 py-3 text-start">
      <div className="flex items-center gap-2">
        <Button variant="soft" onClick={print} disabled={busy}><Printer size={16} />{busy ? 'بيطبع…' : 'طباعة ملصق الرقم'}</Button>
        <span className="text-xs text-muted">ملصق 3.8 × 2.5 سم، الرقم كبير</span>
      </div>
      {printers.length > 0 && (
        <label className="flex items-center gap-2 text-sm">
          <span className="shrink-0 font-semibold">الطابعة</span>
          <Select value={printer} onChange={(e) => { setPrinter(e.target.value); setLabelPrinter(e.target.value || null); }}>
            <option value="">الطابعة الافتراضية في ويندوز</option>
            {printers.map((p) => <option key={p.name} value={p.name}>{p.displayName}</option>)}
          </Select>
        </label>
      )}
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" className="size-4 accent-primary" checked={auto} onChange={(e) => { setAuto(e.target.checked); setAutoPrintLabel(e.target.checked); }} />
        اطبع الملصق تلقائياً أول ما أستلم جهاز
      </label>
    </div>
  );
}
