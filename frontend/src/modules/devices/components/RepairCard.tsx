import type { RepairListRow } from '@shared/types/repairs';
import { Bell, MessageCircle, RotateCcw, UserPlus, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { warrantyBadge, warrantyState } from '../lib/warranty';
import { formatDate, monthTag } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { toast } from 'sonner';
import { useQuickActions } from '@/layouts/QuickActions';
import { canRepeatFor } from '../lib/sameCustomer';
import { STATUS_THEME } from '../lib/statusTheme';
import { debtMessage, readyMessage, sendWhatsApp, waNumber } from '@/lib/whatsapp';
import { userErrorText } from '@/lib/userError';
import { useFeature } from '@/modules/license/hooks/useLicense';

const DAY_MS = 86_400_000;
export const ageInDays = (iso: string, now = Date.now()): number => Math.max(0, Math.floor((now - new Date(iso).getTime()) / DAY_MS));
export function ageLabel(days: number): string {
  if (days === 0) return 'اليوم';
  if (days === 1) return 'يوم';
  if (days === 2) return 'يومين';
  return days <= 10 ? `${days} أيام` : `${days} يوم`;
}
/** A device that sits in the shop gets noticed: calm for 2 days, amber from 3, red from 7. */
const MONTH_TONE = { current: 'bg-success-soft text-success', previous: 'bg-info-soft text-info', older: 'bg-background text-muted' } as const;
const ageTone = (days: number): string => (days >= 7 ? 'bg-danger-soft text-danger' : days >= 3 ? 'bg-warning-soft text-warning' : 'bg-background text-muted');

export function RepairCard({ r, shopName, shopPhone, onOpen, onReady, onFailed, flash = false }: {
  r: RepairListRow; /** blink: the owner came here from a notification about this device */ flash?: boolean; shopName: string; shopPhone: string; onOpen: (id: number) => void; onReady: (id: number) => void; onFailed: (id: number) => void;
}) {
  const { openNewFor } = useQuickActions();
  const days = ageInDays(r.receivedAt);
  const month = monthTag(r.receivedAt);
  const waiting = r.status !== 'delivered';
  const failed = r.status === 'delivered' && r.isFailed;
  const theme = failed ? { ...STATUS_THEME.delivered, Icon: RotateCcw, edge: 'border-s-danger', chip: 'bg-danger-soft text-danger' } : STATUS_THEME[r.status];
  const whatsappAllowed = useFeature('whatsapp');
  const canWhatsApp = whatsappAllowed !== false && r.status === 'ready' && !!r.customer && waNumber(r.customer.phone) !== null;
  const send = () => {
    if (!r.customer) return;
    const text = readyMessage({ name: r.customer.name, device: r.deviceModel, total: r.total, remaining: r.remaining, shopName, shopPhone });
    sendWhatsApp(r.customer.phone, text)
      .then((route) => toast.success(route === 'app' ? 'فُتحت المحادثة في تطبيق واتساب. راجع الرسالة واضغط إرسال.' : 'فُتحت المحادثة في واتساب ويب. راجع الرسالة واضغط إرسال.'))
      .catch((e: Error) => toast.error(userErrorText(e, 'تعذّر فتح واتساب. تحقق من الرقم وحاول مرة أخرى.')));
  };
  /** a «طياري» delivered with a balance: remind the customer on WhatsApp */
  const canRemind = whatsappAllowed !== false && r.isQuick && r.remaining > 0 && !!r.customer && waNumber(r.customer.phone) !== null;
  const remind = () => {
    if (!r.customer) return;
    sendWhatsApp(r.customer.phone, debtMessage({ name: r.customer.name, device: r.deviceModel, remaining: r.remaining, shopName, shopPhone }))
      .then(() => toast.success('فُتحت المحادثة في واتساب. راجع الرسالة واضغط إرسال.'))
      .catch((e: Error) => toast.error(userErrorText(e, 'تعذّر فتح واتساب. تحقق من الرقم وحاول مرة أخرى.')));
  };
  /** a quick job without a device name is known by what was done to it */
  const title = r.deviceModel || (r.isQuick && r.problem ? r.problem : r.deviceType);
  const who = r.customer ? `${r.customer.name}${r.customer.phone ? ` · ${r.customer.phone}` : ''}` : '';

  return (
    <Card data-flash={flash ? '1' : undefined} className={cn('cursor-pointer space-y-2.5 border-s-4 p-3 transition-shadow hover:shadow-md', theme.edge, theme.cardBg, flash && 'flash-card')} onClick={() => onOpen(r.id)}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full', theme.chip)} aria-hidden="true"><theme.Icon size={15} /></span>
          <button type="button" onClick={(e) => { e.stopPropagation(); onOpen(r.id); }} className="min-w-0 truncate text-start text-base font-bold text-foreground hover:text-primary hover:underline" title={`${title} · ${r.deviceCode}`} aria-label={`فتح العملية ${r.deviceCode}`}>{title}</button>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {waiting && <span className={cn('rounded-full px-2 py-0.5 text-xs font-semibold', ageTone(days))} title={`الاستلام: ${formatDate(r.receivedAt)}`}>{ageLabel(days)}</span>}
          {failed && <span className="rounded-full bg-danger-soft px-1.5 py-0.5 text-[11px] font-bold text-danger" title="سُلّم للعميل من غير إصلاح">تعذّر الإصلاح</span>}
          {r.isQuick && <span className="inline-flex items-center gap-0.5 rounded-full bg-warning-soft px-1.5 py-0.5 text-[11px] font-bold text-warning" title="عملية طياري"><Zap size={11} aria-hidden="true" />طياري</span>}
          <span className="ltr text-[11px] text-muted">{r.deviceCode}</span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 truncate text-xs text-muted" title={r.problem ?? undefined}>{r.problem ? `${r.isQuick ? 'العمل' : 'العطل'}: ${r.problem}` : r.isQuick ? 'عمل سريع' : 'العطل لم يُحدَّد بعد'}</div>
        <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold', MONTH_TONE[month.kind])} title={`تاريخ الاستلام: ${formatDate(r.receivedAt)}`}>{month.label}</span>
      </div>

      <div className="flex items-center justify-between gap-2 text-sm">
        <div className="min-w-0">
          <div className="truncate font-semibold">{r.customer?.name ?? '—'}</div>
          {r.customer?.phone && <div className="ltr text-xs text-muted">{r.customer.phone}</div>}
        </div>
        {canRepeatFor(r.customer) && (
          <button type="button" title={`جهاز جديد لنفس العميل (${r.customer.name})`} aria-label={`جهاز جديد لنفس العميل ${r.customer.name}`}
            onClick={(e) => { e.stopPropagation(); if (r.customer) openNewFor(r.customer); }}
            className="shrink-0 rounded-md border border-border p-1.5 text-primary hover:border-primary/60 hover:bg-primary-soft/50"><UserPlus size={15} aria-hidden="true" /></button>
        )}
      </div>

      {r.status === 'delivered' && <div className={cn('text-xs', failed ? 'font-semibold text-danger' : 'text-muted')}>{failed ? 'سُلّم بدون إصلاح' : 'سُلّم'} {formatDate(r.deliveredAt ?? r.receivedAt)} · {formatEgp(r.total)}</div>}
      {r.status === 'delivered' && (() => { const b = warrantyBadge(warrantyState(r)); return b ? <div className={cn('w-fit rounded-full px-2 py-0.5 text-xs font-bold', b.tone === 'success' ? 'bg-success-soft text-success' : b.tone === 'warning' ? 'bg-warning-soft text-warning' : 'bg-border/50 text-muted')}>{b.text}</div> : null; })()}
      {r.remaining > 0 && <div className="rounded-md bg-warning-soft px-2 py-1 text-xs font-bold text-warning">المتبقي {formatEgp(r.remaining)}</div>}

      {canRemind && (
        <Button size="sm" variant="outline" className="w-full border-success/40 text-success hover:bg-success/10" title={`تذكير على واتساب: ${who}`} onClick={(e) => { e.stopPropagation(); remind(); }}><Bell size={14} />ذكّر العميل بالمتبقي</Button>
      )}

      {r.status === 'in_repair' && (
        <div className="flex gap-2">
          <Button size="sm" variant="soft" className="flex-1" onClick={(e) => { e.stopPropagation(); onReady(r.id); }}>الجهاز جاهز؟</Button>
          <Button size="sm" variant="outline" className="shrink-0 border-danger/30 text-danger hover:bg-danger/10" title="تعذّر الإصلاح: تسليم الجهاز للعميل من غير إصلاح" onClick={(e) => { e.stopPropagation(); onFailed(r.id); }}><RotateCcw size={14} />تعذّر الإصلاح</Button>
        </div>
      )}
      {r.status === 'ready' && (
        <div className="flex gap-2">
          <Button size="sm" variant="success" className="flex-1" onClick={(e) => { e.stopPropagation(); onOpen(r.id); }}>تسليم</Button>
          <Button size="sm" variant="outline" disabled={!canWhatsApp} aria-label="إبلاغ العميل بأن جهازه جاهز عبر واتساب" className="shrink-0 border-success/40 text-success hover:bg-success/10"
            title={whatsappAllowed === false ? 'ميزة واتساب غير مشمولة في ترخيصك الحالي' : canWhatsApp ? `سيُرسل إلى: ${who}` : 'لا يوجد رقم هاتف صالح لهذا العميل'}
            onClick={(e) => { e.stopPropagation(); send(); }}><MessageCircle size={15} />ابلغ العميل واتساب</Button>
        </div>
      )}
    </Card>
  );
}
