import type { ItemKind } from '@shared/types/enums';
import type { SupplierRow } from '@shared/types/parties';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { inventoryApi } from '@/api/inventory';
import { suppliersApi } from '@/api/suppliers';
import { treasuryApi } from '@/api/treasury';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/input';
import { cn } from '@/lib/cn';
import { formatEgp, type Piastres } from '@/lib/money';
import { ChoiceChips } from '@/modules/inventory/components/ChoiceChips';
import { parseCount } from '@/modules/inventory/lib/itemForm';
import { useToolWrite } from '../hooks/useTools';

/** How a tool or consumable got here: a line on a supplier invoice, or cash from outside paid out of the drawer. */
type Route = 'supplier' | 'cash';

const KINDS: Array<{ value: ItemKind; label: string }> = [
  { value: 'tool', label: 'أداة' },
  { value: 'consumable', label: 'مادة استهلاكية' },
];

/**
 * «إضافة أداة أو مادة» — the two routes in one dialog, exactly as agreed: a line on a supplier invoice (it becomes a debt on that
 * supplier and can be returned to him later), or a cash purchase from outside the suppliers, paid out of the drawer.
 */
export function AddToolDialog({ open, onOpenChange, route: initialRoute = 'cash', presetName = '', onDone }: {
  open: boolean; onOpenChange: (o: boolean) => void; route?: Route; presetName?: string; onDone?: () => void;
}) {
  const [route, setRoute] = useState<Route>(initialRoute);
  const [kind, setKind] = useState<ItemKind>('tool');
  const [name, setName] = useState(presetName);
  const [supplierId, setSupplierId] = useState<number | null>(null);
  const [boughtFrom, setBoughtFrom] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitCost, setUnitCost] = useState<Piastres | null>(null);
  const [minQuantity, setMinQuantity] = useState('1');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRoute(initialRoute); setName(presetName); setKind('tool'); setSupplierId(null); setBoughtFrom('');
    setQuantity('1'); setUnitCost(null); setMinQuantity('1'); setNote(''); setError(null);
    setDate(new Date().toISOString().slice(0, 10));
  }, [open, initialRoute, presetName]);

  const suppliers = useQuery({ queryKey: ['suppliers', 'list', { q: '', owing: false }], queryFn: () => suppliersApi.list({ q: '' }), enabled: open && route === 'supplier' });
  const drawer = useQuery({ queryKey: ['treasury', 'summary'], queryFn: () => treasuryApi.summary(), enabled: open && route === 'cash' });

  const q = parseCount(quantity);
  const total = typeof q === 'number' && unitCost !== null ? q * unitCost : 0;
  const drawerBalance = drawer.data?.capital.balance ?? 0;
  const after = drawerBalance - total;

  const save = useToolWrite(async () => {
    const qty = typeof q === 'number' ? q : 0;
    if (route === 'cash') {
      return inventoryApi.cashPurchase({
        name: name.trim(), kind, quantity: qty, unitCost: unitCost as number, boughtFrom: boughtFrom.trim() || null,
        note: note.trim() || null, minQuantity: Math.max(1, Number(minQuantity) || 1), purchasedAt: date,
      });
    }
    // From a supplier: the tool becomes ONE line on that supplier's invoice (a debt), and it can be returned to him later.
    return suppliersApi.addInvoice(supplierId as number, {
      lines: [{
        newItem: { name: name.trim(), brand: null, sellPrice: 0, minQuantity: Math.max(1, Number(minQuantity) || 1), kind },
        quantity: qty, unitCost: unitCost as number, kind,
      }],
      paidNow: 0, purchasedAt: date, note: note.trim() || null,
    });
  }, () => {
    toast.success(route === 'cash' ? `تم الشراء من الدرج (${formatEgp(total)})` : 'تمت إضافته على فاتورة المورد');
    onDone?.(); onOpenChange(false);
  });

  const submit = () => {
    setError(null);
    if (!name.trim()) return setError('اسم الأداة أو المادة مطلوب');
    if (typeof q !== 'number' || q < 1) return setError('الكمية يجب أن تكون 1 أو أكثر');
    if (unitCost === null) return setError('سعر الوحدة مطلوب');
    if (route === 'supplier' && supplierId === null) return setError('اختر المورد');
    if (route === 'cash' && after < 0) return setError(`الدرج فيه ${formatEgp(Math.max(drawerBalance, 0))} والمطلوب ${formatEgp(total)}`);
    save.mutate();
  };

  return (
    <DialogShell open={open} onOpenChange={onOpenChange} size="lg" title="إضافة أداة أو مادة"
      description="سجّل الأداة أو المادة على فاتورة المورد، أو اشتريها نقدي من برّه الموردين والفلوس تخرج من الدرج."
      footer={<>
        <Button disabled={save.isPending} onClick={submit}>{save.isPending ? 'جارٍ الحفظ…' : route === 'cash' ? 'إضافة وخصم من الدرج' : 'إضافة على حساب المورد'}</Button>
        <Button variant="outline" onClick={() => onOpenChange(false)}>إلغاء</Button>
      </>}>
      <div className="space-y-4">
        <div role="radiogroup" aria-label="طريقة الشراء" className="grid gap-2 sm:grid-cols-2">
          {([['cash', 'شراء نقدي من الدرج', 'بتدفع كاش من برّه الموردين، المبلغ بيخرج من الدرج في نفس اللحظة'],
             ['supplier', 'من فاتورة مورد', 'سطر جوّه فاتورة المورد، بيتحسب على حسابه وبيبقى له مرتجع']] as const).map(([value, title, hint]) => (
            <button key={value} type="button" role="radio" aria-checked={route === value} onClick={() => setRoute(value)}
              className={cn('rounded-xl border-2 p-3 text-start transition-colors', route === value ? 'border-primary bg-primary-soft/60' : 'border-border hover:bg-background')}>
              <div className="flex items-center gap-2 font-bold"><span className={cn('grid size-4 place-items-center rounded-full border-2', route === value ? 'border-primary' : 'border-border')}>{route === value && <span className="size-2 rounded-full bg-primary" />}</span>{title}</div>
              <p className="mt-1 text-xs leading-5 text-muted">{hint}</p>
            </button>
          ))}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="الاسم *" htmlFor="tool-name" className="sm:col-span-2">
            <Input id="tool-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="مثال: مفك كهربائي دقيق، مادة لاصق أسود YK-E" />
          </Field>
          <Field label="النوع *" htmlFor="tool-kind">
            <ChoiceChips label="نوع الصنف" value={kind} options={KINDS} onChange={(v) => { if (v) setKind(v); }} />
          </Field>
          {route === 'supplier' ? (
            <Field label="المورد *" htmlFor="tool-supplier">
              <Select id="tool-supplier" value={supplierId ?? ''} onChange={(e) => setSupplierId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">اختر المورد</option>
                {(suppliers.data ?? []).map((s: SupplierRow) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
          ) : (
            <Field label="اشتريتها من مين" htmlFor="tool-from">
              <Input id="tool-from" value={boughtFrom} onChange={(e) => setBoughtFrom(e.target.value)} placeholder="سوق العصر، محل تاني…" />
            </Field>
          )}
          <Field label="الكمية *" htmlFor="tool-qty">
            <Input id="tool-qty" inputMode="numeric" dir="ltr" className="text-right" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
          </Field>
          <Field label="سعر الوحدة (ج.م) *" htmlFor="tool-cost">
            <MoneyInput id="tool-cost" value={unitCost} onChange={setUnitCost} />
          </Field>
          <Field label="الحد الأدنى (تنبيه «قربت تخلص»)" htmlFor="tool-min">
            <Input id="tool-min" inputMode="numeric" dir="ltr" className="text-right" value={minQuantity} onChange={(e) => setMinQuantity(e.target.value)} />
          </Field>
          <Field label="التاريخ" htmlFor="tool-date">
            <Input id="tool-date" type="date" dir="ltr" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="ملاحظة" htmlFor="tool-note" className="sm:col-span-2">
            <Input id="tool-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="مثال: معاه بنطات وشاحن" />
          </Field>
        </div>

        <div className="rounded-xl bg-primary-soft/50 p-3 text-sm">
          <div className="flex items-center justify-between"><span className="text-muted">الإجمالي</span><strong className="text-lg">{formatEgp(total)}</strong></div>
          {route === 'cash' && (
            <div className="mt-1 flex items-center justify-between text-xs">
              <span className="text-muted">هيخصم من الدرج {formatEgp(total)} — رصيد الدرج بعد العملية</span>
              <span className={cn('font-bold', after < 0 ? 'text-danger' : 'text-foreground')}>{formatEgp(after)}</span>
            </div>
          )}
          {route === 'supplier' && <p className="mt-1 text-xs text-muted">بيتسجل على حساب المورد كمديونية، والمرتجع بيتعمل من سطر الفاتورة.</p>}
        </div>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </div>
    </DialogShell>
  );
}
