import type { CustomerRow } from '@shared/types/parties';
import { Copy, Pencil, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { ActionMenu } from '@/components/ActionMenu';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/cn';
import { copyText } from '@/lib/clipboard';
import { formatEgp } from '@/lib/money';
import { devicesLabel } from '../lib/devicesLabel';

/** A customer who brought this many devices or more gets the «عميل له N أجهزة» badge. */
const REGULAR_AT = 2;

/** One customer at a glance: name and number on top, the three money figures in a strip, and what he still owes in its own bar. */
export function CustomerCard({ c, onOpen, onEdit, onDelete }: { c: CustomerRow; onOpen: () => void; onEdit: () => void; onDelete: () => void }) {
  const owes = c.remaining > 0;
  const copy = () => { void copyText(c.phone ?? '').then((ok) => (ok ? toast.success('تم نسخ الرقم، الصقه في «عملية صيانة جديدة»') : toast.error('تعذّر النسخ، انسخ الرقم يدوياً'))); };

  return (
    <div onClick={onOpen} className={cn('cursor-pointer space-y-3 rounded-xl border border-border border-s-4 bg-card p-3.5 shadow-[0_1px_2px_rgba(16,24,40,0.05)] transition-shadow hover:shadow-md', owes ? 'border-s-warning' : 'border-s-border')}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(); }} className="block max-w-full truncate text-start text-base font-bold text-foreground hover:text-primary hover:underline" aria-label={`فتح ملف ${c.name}`}>{c.name}</button>
          {c.phone ? (
            <span className="flex items-center gap-1">
              <span className="ltr text-sm text-muted">{c.phone}</span>
              <button type="button" title="نسخ الرقم" aria-label={`نسخ رقم ${c.name}`} onClick={(e) => { e.stopPropagation(); copy(); }}
                className="rounded-md p-1 text-muted transition-colors hover:bg-primary-soft hover:text-primary focus-visible:outline-2 focus-visible:outline-primary"><Copy size={14} /></button>
            </span>
          ) : <span className="text-sm text-muted">بدون رقم</span>}
        </div>
        <div onClick={(e) => e.stopPropagation()}>
          <ActionMenu label={`المزيد لـ ${c.name}`} entries={[
            { label: 'تعديل', icon: <Pencil size={16} />, onSelect: onEdit },
            { label: 'حذف', icon: <Trash2 size={16} />, onSelect: onDelete, danger: true },
          ]} />
        </div>
      </div>

      {c.repairsCount >= REGULAR_AT && <div><Badge className="bg-info-soft text-info">{devicesLabel(c.repairsCount)}</Badge></div>}

      <dl className="grid grid-cols-3 gap-2 rounded-lg bg-background px-3 py-2 text-center">
        <div><dt className="text-[11px] text-muted">العمليات</dt><dd className="text-sm font-bold">{c.repairsCount}</dd></div>
        <div><dt className="text-[11px] text-muted">الإجمالي</dt><dd className="text-sm font-bold">{formatEgp(c.totalBilled)}</dd></div>
        <div><dt className="text-[11px] text-muted">المدفوع</dt><dd className="text-sm font-bold text-success">{formatEgp(c.totalPaid)}</dd></div>
      </dl>

      <div className={cn('flex items-center justify-between rounded-lg px-3 py-2 text-sm font-bold', owes ? 'bg-warning-soft text-warning' : 'bg-background text-muted')}>
        <span>{owes ? 'عليه' : 'المتبقي'}</span><span>{formatEgp(c.remaining)}</span>
      </div>
    </div>
  );
}
