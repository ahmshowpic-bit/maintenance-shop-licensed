import { AlertTriangle, BadgeCheck, Bell, ChevronLeft, PackageCheck, Sparkles, Users, Volume2, VolumeX, Wrench, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AppLink as Link } from '@/components/AppLink';
import { cn } from '@/lib/cn';
import { useAppUpdate } from '@/modules/updates/hooks/useAppUpdate';
import { openUpdateDialog, type AppUpdate } from '@/modules/updates/lib/updates';
import { useSmartAlerts } from '../hooks/useSmartAlerts';
import { playChime } from '../lib/alertSound';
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

/** While a newer version exists: shortly after opening, then every 5 minutes, the first card flips to the update card for a few seconds (with a chime when sound is on). */
function useUpdateFlip(active: boolean, sound: boolean): boolean {
  const [flipped, setFlipped] = useState(false);
  const soundRef = useRef(sound);
  soundRef.current = sound;
  useEffect(() => {
    if (!active) { setFlipped(false); return; }
    let back: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      setFlipped(true);
      if (soundRef.current) playChime('success');
      clearTimeout(back);
      back = setTimeout(() => setFlipped(false), 7000);
    };
    const first = setTimeout(show, 15_000);
    const every = setInterval(show, 5 * 60_000);
    return () => { clearTimeout(first); clearInterval(every); clearTimeout(back); };
  }, [active]);
  return flipped;
}

/** The first alert card with the update card on its back: flipping happens in the same slot, so the sidebar never grows and no alert is pushed out of view. */
function FlipSlot({ a, u, flipped }: { a: SmartAlert; u: AppUpdate; flipped: boolean }) {
  return (
    <div className="[perspective:700px]">
      <div className="relative transition-transform duration-700 [transform-style:preserve-3d]" style={{ transform: flipped ? 'rotateX(180deg)' : 'none' }}>
        <div className={cn('[backface-visibility:hidden]', flipped && 'pointer-events-none')} aria-hidden={flipped}><AlertCard a={a} /></div>
        <div className={cn('absolute inset-0 [backface-visibility:hidden]', !flipped && 'pointer-events-none')} style={{ transform: 'rotateX(180deg)' }} aria-hidden={!flipped}><UpdateCard u={u} /></div>
      </div>
    </div>
  );
}

/** Smart alert cards that live in the sidebar's free space: piled-up repairs, devices waiting for pickup, customers who owe. */
export function SmartAlertsPanel() {
  const { alerts, loaded, error, sound, toggleSound } = useSmartAlerts();
  const urgent = alerts.filter((a) => a.tone !== 'success').length;
  const update = useAppUpdate();
  const flipped = useUpdateFlip(!!update, sound);

  return (
    <section aria-label="التنبيهات الذكية" className="flex min-h-0 flex-1 flex-col px-3 pt-3">
      <header className="mb-1.5 flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-1.5 text-xs font-bold text-white/70">
          <Bell size={14} aria-hidden="true" />التنبيهات
          {urgent > 0 && <span className="rounded-full bg-danger px-1.5 text-[10px] leading-4 text-white" aria-label={`${urgent} تنبيهات تحتاج متابعة`}>{urgent}</span>}
        </div>
        <div className="flex items-center">
          {update && (
            <button type="button" onClick={openUpdateDialog} title={`تحديث جديد متاح: ${update.version}`} aria-label={`تحديث جديد متاح: ${update.version}`}
              className="relative flex size-7 items-center justify-center rounded-md text-emerald-300 transition-colors hover:bg-sidebar-hover hover:text-emerald-200">
              <Sparkles size={16} /><span className="absolute end-1 top-1 size-2 animate-pulse rounded-full bg-emerald-400" aria-hidden="true" />
            </button>
          )}
          <button type="button" onClick={toggleSound} aria-pressed={sound} title={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'} aria-label={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'}
            className="flex size-7 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-sidebar-hover hover:text-white">
          {sound ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-1.5 overflow-hidden pb-2" role="list">
        {error ? (
          <p className="flex items-center gap-2 rounded-xl bg-white/5 p-3 text-xs text-white/70"><AlertTriangle size={15} />تعذّر تحديث التنبيهات</p>
        ) : !loaded ? (
          <div className="h-14 animate-pulse rounded-xl bg-white/5" />
        ) : alerts.length === 0 ? (
          <>
            {update && <UpdateCard u={update} />}
            <p className="flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-success/15 p-3 text-xs font-semibold text-emerald-100"><BadgeCheck size={16} />كل شيء تحت السيطرة، لا توجد تنبيهات</p>
          </>
        ) : alerts.map((a, i) => <div key={a.id} role="listitem">{i === 0 && update ? <FlipSlot a={a} u={update} flipped={flipped} /> : <AlertCard a={a} />}</div>)}
      </div>
    </section>
  );
}
