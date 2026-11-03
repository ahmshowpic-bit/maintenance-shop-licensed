import { BadgeCheck, Bell, ChevronDown, ChevronLeft, PackageCheck, Sparkles, Users, Volume2, VolumeX, Wrench, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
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
    <Link to={a.to} title={`${a.title} — ${a.detail}`} className={cn('group flex items-center gap-2 rounded-lg border px-2 py-1 text-white transition-colors', t.card)}>
      <span className={cn('relative flex size-6 shrink-0 items-center justify-center rounded-md', t.chip)} aria-hidden="true">
        <Icon size={13} />
        {a.tone === 'danger' && <span className="absolute -top-0.5 -end-0.5 size-2 animate-pulse rounded-full bg-white ring-2 ring-danger" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px] leading-4 font-bold">{a.title}</span>
        <span className="block truncate text-[10px] leading-3.5 text-white/75">{a.detail}</span>
      </span>
      <ChevronLeft size={13} className="shrink-0 text-white/50 transition-transform group-hover:-translate-x-0.5" aria-hidden="true" />
    </Link>
  );
}

/** The «new version» card: same size as an alert card, opens the what's-new popup. */
function UpdateCard({ u }: { u: AppUpdate }) {
  return (
    <button type="button" onClick={openUpdateDialog} className="group flex h-full w-full items-center gap-2 rounded-lg border border-emerald-400/50 bg-success/25 px-2 py-1 text-start text-white transition-colors hover:bg-success/35">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-success" aria-hidden="true"><Sparkles size={13} /></span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px] leading-4 font-bold">تحديث جديد متاح</span>
        <span className="block truncate text-[10px] leading-3.5 text-white/75"><span dir="ltr">v{u.version}</span> · اضغط لمعرفة الجديد</span>
      </span>
      <ChevronLeft size={13} className="shrink-0 text-white/50 transition-transform group-hover:-translate-x-0.5" aria-hidden="true" />
    </button>
  );
}

type PanelNotice = ({ kind: 'alert'; a: SmartAlert } | { kind: 'update'; u: AppUpdate }) & { key: string; tone: AlertTone };

const OPEN_STAY_MS = 20_000;     // cards opened by hand fold away by themselves after this
const FLIP_STEP_MS = 130;        // delay between one card flipping and the next
const FLIP_MS = 450;

/** Opened by pressing the header: every notice flips in under the previous one, stays a while, then flips away the same way. */
function useExpander() {
  const [phase, setPhase] = useState<'closed' | 'open' | 'closing'>('closed');
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const clear = () => { timers.current.forEach(clearTimeout); timers.current = []; };
  useEffect(() => clear, []);
  const close = (count: number) => {
    clear();
    setPhase('closing');
    timers.current.push(setTimeout(() => setPhase('closed'), count * FLIP_STEP_MS + FLIP_MS));
  };
  const toggle = (count: number) => {
    if (phase === 'open') { close(count); return; }
    if (phase === 'closing') return;
    clear();
    setPhase('open');
    timers.current.push(setTimeout(() => close(count), OPEN_STAY_MS));
  };
  return { phase, toggle };
}

/** Smart notices in the sidebar. Nothing stays on screen: once in a while (see useNoticeRotation) ONE card slides in and goes away again; pressing «التنبيهات» shows all of them together. */
export function SmartAlertsPanel() {
  const { alerts, sound, toggleSound } = useSmartAlerts();
  const urgent = alerts.filter((a) => a.tone !== 'success').length;
  const update = useAppUpdate();

  const items: PanelNotice[] = [
    ...alerts.map((a) => ({ kind: 'alert' as const, a, key: a.id, tone: a.tone })),
    ...(update ? [{ kind: 'update' as const, u: update, key: 'update', tone: 'success' as const }] : []),
  ];
  const { phase, toggle } = useExpander();
  const expanded = phase !== 'closed';
  const count = Math.max(items.length, 1);
  const rotating = useNoticeRotation(items, sound);
  const shown = expanded ? null : rotating;      // the hourly card steps aside while the full list is open

  return (
    <section aria-label="التنبيهات الذكية" className="flex min-h-0 flex-1 flex-col px-3 pt-3">
      <header className="mb-1.5 flex items-center justify-between gap-1">
        <button type="button" onClick={() => toggle(count)} aria-expanded={phase === 'open'} title="عرض كل التنبيهات"
          className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-bold text-white/70 transition-colors hover:bg-sidebar-hover hover:text-white">
          <Bell size={14} aria-hidden="true" />التنبيهات
          {urgent > 0 && <span className="size-1.5 rounded-full bg-danger" aria-label={`${urgent} تنبيهات تحتاج متابعة`} />}
          <ChevronDown size={13} className={cn('transition-transform duration-300', phase === 'open' && 'rotate-180')} aria-hidden="true" />
        </button>
        <button type="button" onClick={toggleSound} aria-pressed={sound} title={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'} aria-label={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'}
          className="flex size-7 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-sidebar-hover hover:text-white">
          {sound ? <Volume2 size={16} /> : <VolumeX size={16} />}
        </button>
      </header>

      <div className="min-h-0 flex-1 space-y-1 overflow-hidden pb-1 [perspective:700px]" role="status" aria-live="polite">
        {expanded && (items.length === 0
          ? <Flip i={0} out={phase === 'closing'}><p className="flex items-center gap-2 rounded-lg border border-emerald-400/30 bg-success/15 p-2.5 text-xs font-semibold text-emerald-100"><BadgeCheck size={16} />كل شيء تحت السيطرة، لا توجد تنبيهات</p></Flip>
          : items.map((n, i) => <Flip key={n.key} i={i} out={phase === 'closing'}>{n.kind === 'update' ? <UpdateCard u={n.u} /> : <AlertCard a={n.a} />}</Flip>))}
        {shown && (
          <div key={shown.key} className="animate-[notice-in_0.4s_ease-out]">{shown.kind === 'update' ? <UpdateCard u={shown.u} /> : <AlertCard a={shown.a} />}</div>
        )}
      </div>
    </section>
  );
}

/** One card flipping in (or out), each a little after the one before it. */
function Flip({ i, out, children }: { i: number; out: boolean; children: ReactNode }) {
  return (
    <div role="listitem" className="[backface-visibility:hidden]" style={{ animation: `${out ? 'notice-flip-out' : 'notice-flip-in'} ${FLIP_MS}ms ease-out ${i * FLIP_STEP_MS}ms both` }}>{children}</div>
  );
}
