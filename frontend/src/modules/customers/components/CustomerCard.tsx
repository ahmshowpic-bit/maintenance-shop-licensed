import type { CustomerRow } from '@shared/types/parties';
import { AlertCircle, CheckCircle2, Copy, Pencil, Pin, PinOff, Trash2, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { ActionMenu } from '@/components/ActionMenu';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/cn';
import { copyText } from '@/lib/clipboard';
import { formatEgp } from '@/lib/money';
import { customerColor, customerInitial, repairsLabel } from '../lib/customerColor';
import { canRepeatFor } from '@/modules/devices/lib/sameCustomer';
import { devicesLabel } from '../lib/devicesLabel';

/** A customer who brought this many devices or more gets the «عميل له N أجهزة» badge. */
const REGULAR_AT = 2;

/** One customer, raised off the page in his own colour: name and number on the coloured band, the balance in one clear line below. */
export function CustomerCard({ c, onOpen, onEdit, onDelete, onPin, onNewDevice }: { c: CustomerRow; onOpen: () => void; onEdit: () => void; onDelete: () => void; onPin: () => void; onNewDevice: () => void }) {
  const color = customerColor(c.name);
  const owes = c.remaining > 0;
  const canAddDevice = canRepeatFor(c);
  const copy = () => { void copyText(c.phone ?? '').then((ok) => (ok ? toast.success('تم نسخ الرقم') : toast.error('تعذّر النسخ، انسخ الرقم يدوياً'))); };

  return (
    <div onClick={onOpen}
      style={{ boxShadow: `inset 0 1px 0 #fff, 0 2px 4px rgba(16,24,40,0.06), 0 14px 26px -8px ${color.glow}, 0 26px 40px -18px rgba(16,24,40,0.22)` }}
      className="cursor-pointer overflow-hidden rounded-2xl border border-white/80 bg-card transition-transform duration-200 hover:-translate-y-1">
      <div style={{ backgroundImage: `linear-gradient(135deg, ${color.from}, ${color.to})` }} className="flex items-center gap-2.5 px-3.5 pb-4 pt-3.5 text-white">
        <span aria-hidden="true" className="flex size-11 shrink-0 items-center justify-center rounded-full bg-white/20 text-lg font-bold shadow-[inset_0_0_0_2px_rgba(255,255,255,0.55)]">{customerInitial(c.name)}</span>
        <div className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-1">
            {c.pinnedAt && <Pin size={14} className="shrink-0 fill-white" aria-label="مثبّت" role="img" />}
            <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(); }} className="block min-w-0 max-w-full truncate text-start text-base font-bold hover:underline" aria-label={`فتح ملف ${c.name}`}>{c.name}</button>
          </span>
          {c.phone ? (
            <span className="flex items-center gap-1">
              <span className="ltr text-xs text-white/90">{c.phone}</span>
              <button type="button" title="نسخ الرقم" aria-label={`نسخ رقم ${c.name}`} onClick={(e) => { e.stopPropagation(); copy(); }}
                className="rounded-md p-1 text-white/80 transition-colors hover:bg-white/20 hover:text-white focus-visible:outline-2 focus-visible:outline-white"><Copy size={13} /></button>
            </span>
          ) : <span className="text-xs text-white/85">بدون رقم</span>}
        </div>
        <div onClick={(e) => e.stopPropagation()}>
          <ActionMenu label={`المزيد لـ ${c.name}`} triggerClassName="text-white hover:bg-white/20 hover:text-white" entries={[
            ...(canAddDevice ? [{ label: 'جهاز جديد', icon: <UserPlus size={16} />, onSelect: onNewDevice }] : []),
            { label: c.pinnedAt ? 'إلغاء التثبيت' : 'تثبيت العميل', icon: c.pinnedAt ? <PinOff size={16} /> : <Pin size={16} />, onSelect: onPin },
            { label: 'تعديل', icon: <Pencil size={16} />, onSelect: onEdit },
            { label: 'حذف', icon: <Trash2 size={16} />, onSelect: onDelete, danger: true },
          ]} />
        </div>
      </div>

      <div className="space-y-2.5 p-3.5">
        {c.repairsCount === 0 ? (
          <div className="rounded-xl bg-background px-3 py-2.5 text-sm font-semibold text-muted">لا عمليات بعد</div>
        ) : owes ? (
          <div className="flex items-center justify-between rounded-xl bg-warning-soft px-3 py-2.5 font-bold text-warning shadow-[0_6px_14px_-6px_rgba(201,125,0,0.55)]">
            <span className="flex items-center gap-1.5 text-sm"><AlertCircle size={16} aria-hidden="true" />المتبقي عليه</span><span className="text-base">{formatEgp(c.remaining)}</span>
          </div>
        ) : (
          <div className="flex items-center justify-between rounded-xl bg-success-soft px-3 py-2.5 text-sm font-bold text-success">
            <span className="flex items-center gap-1.5"><CheckCircle2 size={16} aria-hidden="true" />مسدّد</span><span>{formatEgp(0)}</span>
          </div>
        )}
        {c.repairsCount > 0 && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            {c.repairsCount >= REGULAR_AT ? <Badge className="bg-info-soft text-info">{devicesLabel(c.repairsCount)}</Badge> : <span>{repairsLabel(c.repairsCount)}</span>}
            <span>·</span><span>إجمالي {formatEgp(c.totalBilled)}</span>
            {owes && <><span>·</span><span className={cn('text-success')}>مدفوع {formatEgp(c.totalPaid)}</span></>}
          </div>
        )}
        {canAddDevice && (
          <button type="button" aria-label={`جهاز جديد للعميل ${c.name}`} title={`استلام جهاز جديد للعميل ${c.name}`}
            onClick={(e) => { e.stopPropagation(); onNewDevice(); }}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-primary/30 px-3 py-2 text-sm font-bold text-primary hover:border-primary/60 hover:bg-primary-soft/50"><UserPlus size={15} aria-hidden="true" />جهاز جديد</button>
        )}
      </div>
    </div>
  );
}
