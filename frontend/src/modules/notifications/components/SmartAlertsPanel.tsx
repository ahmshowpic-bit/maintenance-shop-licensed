import { AlertTriangle, BadgeCheck, Bell, ChevronLeft, PackageCheck, Users, Volume2, VolumeX, Wrench, type LucideIcon } from 'lucide-react';
import { AppLink as Link } from '@/components/AppLink';
import { cn } from '@/lib/cn';
import { useSmartAlerts } from '../hooks/useSmartAlerts';
import type { AlertTone, SmartAlert } from '../lib/alerts';

const ICON: Record<SmartAlert['id'], LucideIcon> = { stuck: Wrench, ready: PackageCheck, debtors: Users };
const TONE: Record<AlertTone, { card: string; chip: string }> = {
  danger: { card: 'border-red-400/50 bg-danger/25 hover:bg-danger/35', chip: 'bg-danger text-white' },
  warning: { card: 'border-amber-400/50 bg-warning/25 hover:bg-warning/35', chip: 'bg-warning text-white' },
  success: { card: 'border-emerald-400/50 bg-success/25 hover:bg-success/35', chip: 'bg-success text-white' },
};

function AlertCard({ a }: { a: SmartAlert }) {
  const Icon = ICON[a.id];
  const t = TONE[a.tone];
  return (
    <Link to={a.to} className={cn('group flex items-center gap-2 rounded-lg border px-2 py-1.5 text-white transition-colors', t.card)}>
      <span className={cn('relative flex size-7 shrink-0 items-center justify-center rounded-md', t.chip)} aria-hidden="true">
        <Icon size={15} />
        {a.tone === 'danger' && <span className="absolute -top-0.5 -end-0.5 size-2 animate-pulse rounded-full bg-white ring-2 ring-danger" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs leading-4 font-bold">{a.title}</span>
        <span className="block text-[10px] leading-3.5 text-white/75">{a.detail}</span>
      </span>
      <ChevronLeft size={13} className="shrink-0 text-white/50 transition-transform group-hover:-translate-x-0.5" aria-hidden="true" />
    </Link>
  );
}

/** Smart alert cards that live in the sidebar's free space: piled-up repairs, devices waiting for pickup, customers who owe. */
export function SmartAlertsPanel() {
  const { alerts, loaded, error, sound, toggleSound } = useSmartAlerts();
  const urgent = alerts.filter((a) => a.tone !== 'success').length;

  return (
    <section aria-label="التنبيهات الذكية" className="flex min-h-0 flex-1 flex-col px-3 pt-3">
      <header className="mb-1.5 flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1.5 text-xs font-bold text-white/70">
          <Bell size={14} aria-hidden="true" />التنبيهات
          {urgent > 0 && <span className="rounded-full bg-danger px-1.5 text-[10px] leading-4 text-white" aria-label={`${urgent} تنبيهات تحتاج متابعة`}>{urgent}</span>}
        </div>
        <button type="button" onClick={toggleSound} aria-pressed={sound} title={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'} aria-label={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'}
          className="flex size-7 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-sidebar-hover hover:text-white">
          {sound ? <Volume2 size={16} /> : <VolumeX size={16} />}
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-1.5 overflow-hidden pb-2" role="list">
        {error ? (
          <p className="flex items-center gap-2 rounded-xl bg-white/5 p-3 text-xs text-white/70"><AlertTriangle size={15} />تعذّر تحديث التنبيهات</p>
        ) : !loaded ? (
          <div className="h-14 animate-pulse rounded-xl bg-white/5" />
        ) : alerts.length === 0 ? (
          <p className="flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-success/15 p-3 text-xs font-semibold text-emerald-100"><BadgeCheck size={16} />كل شيء تحت السيطرة، لا توجد تنبيهات</p>
        ) : alerts.map((a) => <div key={a.id} role="listitem"><AlertCard a={a} /></div>)}
      </div>
    </section>
  );
}
