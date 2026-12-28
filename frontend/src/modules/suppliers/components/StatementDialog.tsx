import { itemLabel } from '@/lib/itemName';
import type { SupplierPurchaseRow, SupplierRow } from '@shared/types/parties';
import { RotateCcw, Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { suppliersApi } from '@/api/suppliers';
import { Button } from '@/components/ui/button';
import { DialogShell } from '@/components/ui/dialog';
import { SUPPLIER_RETURN_REASON_LABEL } from '@shared/types/enums';
import { formatDate } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { useStatement, useSupplierWrite } from '../hooks/useSuppliers';
import { ReturnDialog } from './ReturnDialog';
import { userErrorText } from '@/lib/userError';

const th = 'whitespace-nowrap px-3 py-2 text-start text-xs font-bold text-muted';
const td = 'px-3 py-2.5';

/** Account statement: every invoice and every payment. A line is never removed: an unpaid one can be CANCELLED (its
 *  stock goes back out of the inventory) and it stays here marked «ملغي», with a way to bring it back. */
export function StatementDialog({ supplier, onClose }: { supplier: SupplierRow | null; onClose: () => void }) {
  const q = useStatement(supplier?.id ?? null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [returning, setReturning] = useState<SupplierPurchaseRow | null>(null);
  const del = useSupplierWrite((v: { supplierId: number; purchaseId: number }) => suppliersApi.removePurchase(v.supplierId, v.purchaseId), () => { toast.success('تم إلغاء السطر — لسه ظاهر في الكشف'); setConfirm(null); });
  const restore = useSupplierWrite((v: { supplierId: number; purchaseId: number }) => suppliersApi.restorePurchase(v.supplierId, v.purchaseId), () => { toast.success('تم إرجاع السطر والمخزون رجع زي ما كان'); });
  const s = q.data?.supplier ?? supplier;

  return (
    <DialogShell open={supplier !== null} onOpenChange={(o) => { if (!o) { setConfirm(null); onClose(); } }} size="xl" title={supplier ? `كشف حساب: ${supplier.name}` : ''} description={supplier?.phone ?? undefined}>
      {s && (
        <div className="space-y-5">
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-lg border border-border p-3"><div className="text-xs text-muted">إجمالي المشتريات</div><div className="font-extrabold">{formatEgp(s.totalPurchases)}</div></div>
            <div className="rounded-lg border border-border p-3"><div className="text-xs text-muted">المدفوع</div><div className="font-extrabold text-success">{formatEgp(s.totalPaid)}</div></div>
            <div className="rounded-lg border border-border p-3"><div className="text-xs text-muted">المتبقي</div><div className={`font-extrabold ${s.outstanding > 0 ? 'text-warning' : ''}`}>{formatEgp(s.outstanding)}</div></div>
          </div>
          {q.isPending ? <p className="p-6 text-center text-muted">جارٍ التحميل…</p> : q.isError ? <p role="alert" className="p-6 text-center text-danger">{userErrorText(q.error, 'تعذّر تحميل كشف الحساب.')}</p> : (
            <>
              <section>
                <h3 className="mb-2 font-bold">الفواتير ({q.data.purchases.length})</h3>
                {q.data.purchases.length === 0 ? <p className="rounded-lg border border-border p-5 text-center text-sm text-muted">لا توجد فواتير</p> : (
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full min-w-[680px] text-sm">
                      <thead className="border-b border-border bg-background/70"><tr><th className={th}>التاريخ</th><th className={th}>الصنف</th><th className={th}>الكمية</th><th className={th}>سعر الوحدة</th><th className={th}>الإجمالي</th><th className={th}>المدفوع</th><th className={th}>المتبقي</th><th className={th}>المرتجع</th><th className={th}></th></tr></thead>
                      <tbody className="divide-y divide-border">
                        {q.data.purchases.map((p) => (
                          <tr key={p.id} className={p.cancelledAt ? 'bg-background/60 opacity-70' : undefined}>
                            <td className={`${td} whitespace-nowrap text-xs text-muted`}>{formatDate(p.purchasedAt)}</td>
                            <td className={td}>
                              <div className="flex items-center gap-2 font-semibold">
                                <span className={p.cancelledAt ? 'line-through' : ''}>{itemLabel(p.itemName, p.itemBrand)}</span>
                                {p.cancelledAt && <span className="rounded bg-danger/15 px-1.5 py-0.5 text-[11px] font-bold text-danger">ملغي</span>}
                              </div>
                              {p.itemId !== null && <div className="text-xs text-muted">من المخزون</div>}
                            </td>
                            <td className={td}>{p.quantity}</td><td className={td}>{formatEgp(p.unitCost)}</td>
                            <td className={`${td} font-semibold`}>{formatEgp(p.totalCost)}</td>
                            <td className={`${td} text-success`}>{formatEgp(p.paidAmount)}</td>
                            <td className={`${td} font-bold ${p.remaining > 0 ? 'text-warning' : 'text-muted'}`}>{formatEgp(p.remaining)}</td>
                            <td className={`${td} text-xs text-muted`}>{p.returnedQty > 0 ? `${p.returnedQty} رجع` : '—'}</td>
                            <td className={td}>
                              {p.returnableQty > 0 && (
                                <Button size="icon" variant="ghost" title="مرتجع للمورد" aria-label={`مرتجع ${itemLabel(p.itemName, p.itemBrand)}`} onClick={() => setReturning(p)}><RotateCcw size={16} /></Button>
                              )}
                              {p.cancelledAt ? (
                                <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate({ supplierId: p.supplierId, purchaseId: p.id })}>
                                  <Undo2 size={15} /> رجّع السطر
                                </Button>
                              ) : p.paidAmount === 0 && (confirm === p.id
                                ? <Button size="sm" variant="danger" disabled={del.isPending} onClick={() => del.mutate({ supplierId: p.supplierId, purchaseId: p.id })}>تأكيد الإلغاء</Button>
                                : <Button size="icon" variant="ghost" className="text-danger" title="إلغاء السطر (مايتحذفش)" aria-label={`إلغاء سطر ${itemLabel(p.itemName, p.itemBrand)}`} onClick={() => setConfirm(p.id)}><Trash2 size={16} /></Button>)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              <section>
                <h3 className="mb-2 font-bold">سطور ملغية ({q.data.purchases.filter((p) => p.cancelledAt).length})</h3>
                {q.data.purchases.filter((p) => p.cancelledAt).length === 0
                  ? <p className="rounded-lg border border-border p-5 text-center text-sm text-muted">مفيش سطور ملغية</p>
                  : (
                    <div className="overflow-x-auto rounded-lg border border-border">
                      <table className="w-full text-sm">
                        <thead className="border-b border-border bg-background/70"><tr><th className={th}>تاريخ الإلغاء</th><th className={th}>الصنف</th><th className={th}>الكمية</th><th className={th}>القيمة</th><th className={th}></th></tr></thead>
                        <tbody className="divide-y divide-border">
                          {q.data.purchases.filter((p) => p.cancelledAt).map((p) => (
                            <tr key={`c-${p.id}`}>
                              <td className={`${td} whitespace-nowrap text-xs text-muted`}>{formatDate(p.cancelledAt as string)}</td>
                              <td className={td}>{itemLabel(p.itemName, p.itemBrand)}</td>
                              <td className={td}>{p.quantity}</td>
                              <td className={`${td} font-semibold`}>{formatEgp(p.totalCost)}</td>
                              <td className={td}>
                                <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate({ supplierId: p.supplierId, purchaseId: p.id })}>
                                  <Undo2 size={15} /> رجّع السطر
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
              </section>
              <section>
                <h3 className="mb-2 font-bold">الدفعات ({q.data.payments.length})</h3>
                {q.data.payments.length === 0 ? <p className="rounded-lg border border-border p-5 text-center text-sm text-muted">لا توجد دفعات</p> : (
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                      <thead className="border-b border-border bg-background/70"><tr><th className={th}>التاريخ</th><th className={th}>المبلغ</th><th className={th}>ملاحظة</th></tr></thead>
                      <tbody className="divide-y divide-border">
                        {q.data.payments.map((p) => (
                          <tr key={p.id}><td className={`${td} whitespace-nowrap text-xs text-muted`}>{formatDate(p.paidAt)}</td><td className={`${td} font-semibold text-success`}>{formatEgp(p.amount)}</td><td className={`${td} text-muted`}>{p.note ?? '—'}</td></tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
              <section>
                <h3 className="mb-2 font-bold">المرتجعات ({q.data.returns?.length ?? 0})</h3>
                {(q.data.returns ?? []).length === 0 ? <p className="rounded-lg border border-border p-5 text-center text-sm text-muted">لا توجد مرتجعات</p> : (
                  <div className="overflow-x-auto rounded-lg border border-border">
                    <table className="w-full text-sm">
                      <thead className="border-b border-border bg-background/70"><tr><th className={th}>التاريخ</th><th className={th}>الصنف</th><th className={th}>الكمية</th><th className={th}>القيمة</th><th className={th}>السبب</th></tr></thead>
                      <tbody className="divide-y divide-border">
                        {(q.data.returns ?? []).map((r) => (
                          <tr key={r.id}>
                            <td className={`${td} whitespace-nowrap text-xs text-muted`}>{formatDate(r.returnedAt)}</td>
                            <td className={td}>{r.itemName}</td><td className={td}>{r.quantity}</td>
                            <td className={`${td} font-semibold text-primary`}>{formatEgp(r.totalCost)}</td>
                            <td className={`${td} text-xs text-muted`}>{SUPPLIER_RETURN_REASON_LABEL[r.reason] ?? r.reason}{r.note ? ` · ${r.note}` : ''}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      )}
      {s && <ReturnDialog supplier={s} purchase={returning} onClose={() => setReturning(null)} />}
    </DialogShell>
  );
}
