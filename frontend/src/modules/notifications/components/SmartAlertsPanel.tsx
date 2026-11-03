import { Bell, ChevronLeft, PackageCheck, Sparkles, Users, Volume2, VolumeX, Wrench, type LucideIcon } from 'lucide-react';
import { AppLink as Link } from '@/components/AppLink';
import { cn } from '@/lib/cn';
import { useAppUpdate } from '@/modules/updates/hooks/useAppUpdate';
import { openUpdateDialog, type AppUpdate } from '@/modules/updates/lib/updates';
import { useSmartAlerts } from '../hooks/useSmartAlerts';
import { useNoticeRotation } from '../hooks/useNoticeRotation';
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

/** The «new version» card: same size as an alert card, opens the what's-new popup. */
function UpdateCard({ u }: { u: AppUpdate }) {
  return (
    <button type="button" onClick={openUpdateDialog} className="group flex h-full w-full items-center gap-2 rounded-lg border border-emerald-400/50 bg-success/25 px-2 py-1.5 text-start text-white transition-colors hover:bg-success/35">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-success" aria-hidden="true"><Sparkles size={15} /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs leading-4 font-bold">تحديث جديد متاح</span>
        <span className="block text-[10px] leading-3.5 text-white/75"><span dir="ltr">v{u.version}</span> · اضغط لمعرفة الجديد</span>
      </span>
      <ChevronLeft size={13} className="shrink-0 text-white/50 transition-transform group-hover:-translate-x-0.5" aria-hidden="true" />
    </button>
  );
}

type PanelNotice = ({ kind: 'alert'; a: SmartAlert } | { kind: 'update'; u: AppUpdate }) & { key: string; tone: AlertTone };

/** Smart notices in the sidebar. Nothing stays on screen: once in a while (see useNoticeRotation) ONE card slides in (late devices, then ready devices, then debtors, then the new version…) and goes away again. */
export function SmartAlertsPanel() {
  const { alerts, sound, toggleSound } = useSmartAlerts();
  const urgent = alerts.filter((a) => a.tone !== 'success').length;
  const update = useAppUpdate();

  const items: PanelNotice[] = [
    ...alerts.map((a) => ({ kind: 'alert' as const, a, key: a.id, tone: a.tone })),
    ...(update ? [{ kind: 'update' as const, u: update, key: 'update', tone: 'success' as const }] : []),
  ];
  const shown = useNoticeRotation(items, sound);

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

      <div className="min-h-0 flex-1 overflow-hidden pb-2" role="status" aria-live="polite">
        {shown && (
          <div key={shown.key} className="animate-[notice-in_0.4s_ease-out]">{shown.kind === 'update' ? <UpdateCard u={shown.u} /> : <AlertCard a={shown.a} />}</div>
        )}
      </div>
    </section>
  );
}
