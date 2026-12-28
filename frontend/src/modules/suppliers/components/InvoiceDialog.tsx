import { ITEM_KIND_LABEL } from '@shared/types/enums';
import type { SupplierRow } from '@shared/types/parties';
import { Plus, Trash2, X } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { inventoryApi } from '@/api/inventory';
import { suppliersApi } from '@/api/suppliers';
import { MoneyInput } from '@/components/MoneyInput';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { formatEgp, type Piastres } from '@/lib/money';
import { ChoiceChips, SuggestionChips } from '@/modules/inventory/components/ChoiceChips';
import { useBrands, useCategories, useStockAlerts } from '@/modules/inventory/hooks/useInventory';
import {
  addLine, emptyLine, pickInto, filledLines, hasErrors, invoiceSplit, invoiceTotal, lineFromItem, lineTotal, newItemLine, priceWithMargin,
  toInvoiceBody, validateInvoice, type InvoiceErrors, type InvoiceLine,
} from '../lib/invoiceForm';
import { useSupplierWrite } from '../hooks/useSuppliers';
import { ItemCombobox } from './ItemCombobox';

/** A whole supplier invoice: many lines, every line an inventory item (existing, or created on the spot). */
export function InvoiceDialog({ supplier, onClose }: { supplier: SupplierRow | null; onClose: () => void }) {
  return supplier ? <Inner key={supplier.id} supplier={supplier} onClose={onClose} /> : null;
}

const focusSoon = (selector: string) => requestAnimationFrame(() => document.querySelector<HTMLElement>(selector)?.focus());

function Inner({ supplier, onClose }: { supplier: SupplierRow; onClose: () => void }) {
  const [lines, setLines] = useState<InvoiceLine[]>([emptyLine(1)]);
  const keyRef = useRef(2);
  const [paidNow, setPaidNow] = useState<Piastres | null>(null);
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<InvoiceErrors>({ lines: {} });
  const [lastCategory, setLastCategory] = useState<number | null>(null);

  const cats = useCategories();
  const brands = useBrands();
  const alerts = useStockAlerts();
  const categories = cats.data ?? [];
  const total = invoiceTotal(lines);
  const split = invoiceSplit(lines);

  const key = () => keyRef.current++;
  const patchLine = (k: number, p: Partial<InvoiceLine>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...p } : l)));
  /** From a chip: add (or merge) and jump to the quantity of the row that now holds the item. */
  const add = (line: InvoiceLine) => {
    const r = addLine(lines, line);
    setLines(r.lines);
    setErrors((e) => ({ ...e, general: undefined }));
    focusSoon(`[data-line="${r.key}"][data-field="qty"]`);
  };
  /** From the combobox of row `rowKey`. */
  const pick = (rowKey: number, line: InvoiceLine, focus: 'qty' | 'cost') => {
    const r = pickInto(lines, rowKey, line);
    setLines(r.lines);
    setErrors((e) => ({ ...e, general: undefined }));
    focusSoon(`[data-line="${r.key}"][data-field="${focus}"]`);
  };
  const addEmptyRow = () => { const k = key(); setLines((ls) => [...ls, emptyLine(k)]); focusSoon(`[data-line="${k}"][data-field="item"]`); };

  const save = useSupplierWrite((body: ReturnType<typeof toInvoiceBody>) => suppliersApi.addInvoice(supplier.id, body), (r) => {
    const created = lines.filter((l) => l.mode === 'new').length;
    toast.success(`تمت إضافة الفاتورة (${r.purchases.length} صنف، ${formatEgp(r.purchases.reduce((s, p) => s + p.totalCost, 0))})${created ? ` وأُضيف ${created} صنف جديد للمخزون` : ''}${r.payment ? ' وخُصم المدفوع من الدرج' : ' على الحساب'}`);
    onClose();
  });
  const submit = () => {
    const e = validateInvoice(lines, paidNow);
    setErrors(e);
    if (!hasErrors(e)) save.mutate(toInvoiceBody(lines, paidNow, note));
  };

  const shortages = alerts.data ?? [];
  // from the shortages filter inside the item search: added like any other item, quantity 1
  const addShortage = async (a: (typeof shortages)[number]) => { const it = await inventoryApi.get(a.itemId); add(lineFromItem(key(), it)); };

  return (
    <DialogShell
      open onOpenChange={(o) => !o && onClose()} size="xl" title={`فاتورة شراء من ${supplier.name}`}
      description="أضف الأصناف واحداً تلو الآخر. تُسجَّل الفاتورة بقيمتها كاملة كمديونية، وما تدفعه الآن يخرج من الدرج، وكل صنف يدخل المخزون."
      footer={<>
        <Button disabled={save.isPending} onClick={submit}>{save.isPending ? 'جارٍ الحفظ…' : `تسجيل الفاتورة${total > 0 ? ` (${formatEgp(total)})` : ''}`}</Button>
        <Button variant="outline" onClick={onClose}>إلغاء</Button>
      </>}
    >
      <div className="space-y-4">
        {errors.general && <p role="alert" className="text-sm text-danger">{errors.general}</p>}

        <div className="space-y-3">
          {lines.map((l, idx) => {
            const le = errors.lines[l.key] ?? {};
            const lt = lineTotal(l);
            return (
              <div key={l.key} className="rounded-xl border border-border p-3">
                <div className="grid items-start gap-2 md:grid-cols-[minmax(0,1fr)_88px_140px_110px_36px]">
                  <div>
                    {l.mode === 'empty' ? (
                      <ItemCombobox lineKey={l.key} autoFocus={idx === 0 && lines.length === 1} invalid={!!le.item}
                        onPickItem={(it) => pick(l.key, lineFromItem(l.key, it), 'qty')}
                        shortages={shortages} onPickShortage={(a) => void addShortage(a)}
                        onPickNew={(name) => pick(l.key, newItemLine(l.key, name, lastCategory ?? (categories.length === 1 ? categories[0]!.id : null)), 'cost')} />
                    ) : l.mode === 'item' ? (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-primary-soft/40 px-3 py-2">
                        <span className="font-semibold">{l.name}</span>
                        <Button size="icon" variant="ghost" aria-label="تغيير الصنف" onClick={() => patchLine(l.key, emptyLine(l.key))}><X size={15} /></Button>
                      </div>
                    ) : (
                      <div className="space-y-1">
                        <Input aria-label="اسم الصنف الجديد" aria-invalid={!!le.item} value={l.name} onChange={(e) => patchLine(l.key, { name: e.target.value })} />
                        <span className="inline-block rounded-full bg-warning-soft px-2 py-0.5 text-xs font-bold text-warning">صنف جديد سيُضاف للمخزون</span>
                      </div>
                    )}
                    {le.item && <p className="mt-1 text-xs text-danger">{le.item}</p>}
                    {l.mode !== 'empty' && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <span className="text-[11px] font-bold text-muted">النوع</span>
                        {l.mode === 'item' ? (
                          <span className="rounded-md bg-primary-soft px-2 py-0.5 text-[11px] font-bold text-primary">{ITEM_KIND_LABEL[l.kind]}</span>
                        ) : (
                          <ChoiceChips label="نوع الصنف الجديد" value={l.kind}
                            options={[{ value: 'part' as const, label: 'قطعة' }, { value: 'tool' as const, label: 'أداة' }, { value: 'consumable' as const, label: 'مادة استهلاكية' }]}
                            onChange={(v) => { if (v) patchLine(l.key, { kind: v, ...(v === 'part' ? {} : { categoryId: null, sellPrice: 0 }) }); }} />
                        )}
                        {l.kind !== 'part' && <span className="text-[11px] text-muted">يدخل قسم «الأدوات» ومش بيتحسب في المخزون</span>}
                      </div>
                    )}
                  </div>
                  <div>
                    <Input data-line={l.key} data-field="qty" aria-label="الكمية" inputMode="numeric" dir="ltr" className="text-right" aria-invalid={!!le.quantity} placeholder="الكمية" value={l.quantity}
                      disabled={l.mode === 'empty'} onFocus={(e) => e.target.select()} onChange={(e) => patchLine(l.key, { quantity: e.target.value })}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); focusSoon(`[data-line="${l.key}"][data-field="cost"]`); } }} />
                    {le.quantity && <p className="mt-1 text-xs text-danger">{le.quantity}</p>}
                  </div>
                  <div>
                    <MoneyInput aria-label="سعر الوحدة" placeholder="سعر الوحدة" disabled={l.mode === 'empty'} value={l.unitCost} onChange={(v) => patchLine(l.key, { unitCost: v })} data-line={l.key} data-field="cost"
                      onEnter={() => { if (idx === lines.length - 1) addEmptyRow(); else focusSoon(`[data-line="${lines[idx + 1]!.key}"][data-field="item"]`); }} />
                    {le.unitCost && <p className="mt-1 text-xs text-danger">{le.unitCost}</p>}
                  </div>
                  <div className="py-2 text-sm font-bold md:text-center">{lt === null ? '—' : formatEgp(lt)}</div>
                  <Button size="icon" variant="ghost" className="text-danger" aria-label="حذف السطر" onClick={() => setLines((ls) => (ls.length === 1 ? [emptyLine(l.key)] : ls.filter((x) => x.key !== l.key)))}><Trash2 size={16} /></Button>
                </div>

                {l.mode === 'new' && l.kind === 'part' && (
                  <div className="mt-3 grid gap-3 border-t border-dashed border-border pt-3 md:grid-cols-2">
                    <div className="space-y-1.5 md:col-span-2">
                      <div className="text-xs font-bold text-muted">التصنيف *</div>
                      <ChoiceChips label="تصنيف الصنف الجديد" value={l.categoryId} options={categories.map((c) => ({ value: c.id, label: c.name }))}
                        onChange={(v) => { if (v !== null) setLastCategory(v); patchLine(l.key, { categoryId: v }); }} />
                      {le.categoryId && <p className="text-xs text-danger">{le.categoryId}</p>}
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-xs font-bold text-muted">الشركة</div>
                      <Input aria-label="الشركة" list={`brands-${l.key}`} value={l.brand} onChange={(e) => patchLine(l.key, { brand: e.target.value })} placeholder="اختياري" />
                      <datalist id={`brands-${l.key}`}>{(brands.data ?? []).map((b) => <option key={b} value={b} />)}</datalist>
                      <SuggestionChips label="الشركات" onPick={(b) => patchLine(l.key, { brand: String(b) })} items={(brands.data ?? []).slice(0, 6).map((b) => ({ key: b, label: b }))} />
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-xs font-bold text-muted">سعر البيع (ج.م) *</div>
                      <MoneyInput aria-label="سعر البيع" value={l.sellPrice} onChange={(v) => patchLine(l.key, { sellPrice: v })} />
                      {l.unitCost !== null && l.unitCost > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">جملة +
                          {[20, 30, 50].map((p) => <button key={p} type="button" className="rounded-full border border-border px-2 py-0.5 font-semibold hover:bg-primary-soft" onClick={() => patchLine(l.key, { sellPrice: priceWithMargin(l.unitCost!, p) })}>{p}%</button>)}
                        </div>
                      )}
                      {le.sellPrice && <p className="text-xs text-danger">{le.sellPrice}</p>}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          <Button onClick={addEmptyRow}><Plus size={16} />إضافة صنف</Button>
        </div>

        <div className="grid gap-3 rounded-xl bg-primary-soft/50 p-4 md:grid-cols-[1fr_1fr]">
          <div className="space-y-1">
            <div className="text-xs text-muted">إجمالي الفاتورة ({filledLines(lines).length} صنف)</div>
            <div className="text-2xl font-extrabold text-primary">{formatEgp(total)}</div>
            {paidNow !== null && paidNow > 0 && paidNow <= total && <div className="text-sm text-muted">يتبقى على الحساب {formatEgp(total - paidNow)}</div>}
            {filledLines(lines).length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs">
                <span className="rounded-md bg-background px-2 py-1"><b>{split.partsCount}</b> أصناف للمخزن — <b>{formatEgp(split.partsTotal)}</b></span>
                {split.toolsCount > 0 && <span className="rounded-md bg-indigo-50 px-2 py-1 text-indigo-700"><b>{split.toolsCount}</b> لقسم الأدوات — <b>{formatEgp(split.toolsTotal)}</b></span>}
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <label htmlFor="inv-paid" className="text-xs font-bold text-muted">المدفوع الآن (ج.م)</label>
            <div className="flex gap-2">
              <MoneyInput id="inv-paid" value={paidNow} onChange={setPaidNow} placeholder="0 = كله آجل" />
              <Button variant="outline" disabled={total === 0} onClick={() => setPaidNow(total)}>الكل</Button>
              <Button variant="ghost" disabled={paidNow === null} onClick={() => setPaidNow(null)}>آجل</Button>
            </div>
            {errors.paidNow && <p className="text-xs text-danger">{errors.paidNow}</p>}
          </div>
          <div className="md:col-span-2"><Input aria-label="ملاحظة على الفاتورة" placeholder="ملاحظة على الفاتورة (اختياري): رقم الفاتورة، من استلمها…" value={note} onChange={(e) => setNote(e.target.value)} /></div>
        </div>
      </div>
    </DialogShell>
  );
}
