import { BadgeCheck, Bell, Boxes, PackageCheck, Sparkles, Truck, Users, Volume2, VolumeX, Wrench, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AppLink as Link } from '@/components/AppLink';
import { cn } from '@/lib/cn';
import { useAppUpdate } from '@/modules/updates/hooks/useAppUpdate';
import { openUpdateDialog } from '@/modules/updates/lib/updates';
import { useSmartAlerts } from '../hooks/useSmartAlerts';
import type { AlertTone, SmartAlert } from '../lib/alerts';

const ICON: Record<SmartAlert['id'], LucideIcon> = { stuck: Wrench, ready: PackageCheck, stock: Boxes, suppliers: Truck, debtors: Users };
const TONE_CLASS: Record<AlertTone, string> = { danger: 'nt-danger', warning: 'nt-warning', success: 'nt-success' };

const SHOW_MS = 4_000;           // how long each notice stays in the banner (a little longer for long text, see showFor)
const SHOW_MAX_MS = 6_000;

/** One notice, whatever it comes from (an alert or the «new version» card). */
interface Notice {
  key: string; tone: AlertTone; icon: LucideIcon;
  count: string | null;          // number on the chip; null = no number (the update)
  title: string; detail: string; to?: string; onClick?: () => void;
}

const shownCount = (n: number) => (n > 99 ? '99+' : String(n));
const showFor = (n: Notice): number => Math.min(SHOW_MAX_MS, SHOW_MS + Math.max(0, n.title.length + n.detail.length - 40) * 40);

function Chip({ n, active, onHover }: { n: Notice; active: boolean; onHover: () => void }) {
  const Icon = n.icon;
  const body = (
    <>
      {n.count !== null ? <span className="notice-chip-count">{n.count}</span> : null}
      <Icon size={n.count !== null ? 12 : 18} className="opacity-85" aria-hidden="true" />
    </>
  );
  const cls = cn('notice-chip', TONE_CLASS[n.tone], active && 'is-active');
  const common = { title: `${n.title} — ${n.detail}`, 'aria-label': `${n.title}. ${n.detail}`, onMouseEnter: onHover, onFocus: onHover };
  return n.to
    ? <Link to={n.to} className={cls} {...common}>{body}</Link>
    : <button type="button" onClick={n.onClick} className={cls} {...common}>{body}</button>;
}

/** The full text of one notice: what it is + the detail line. Pressing it opens what it is about. */
function Banner({ n }: { n: Notice }) {
  const Icon = n.icon;
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-extrabold leading-snug">{n.title}</span>
        <span className="mt-0.5 block text-[11px] font-medium leading-snug text-white/80">{n.detail}</span>
      </span>
      <Icon size={18} className="shrink-0 text-white/75" aria-hidden="true" />
    </>
  );
  const cls = cn('notice-banner', TONE_CLASS[n.tone], 'motion-safe:animate-[notice-swap_0.35s_ease-out]');
  return n.to ? <Link to={n.to} className={cls}>{body}</Link> : <button type="button" onClick={n.onClick} className={cls}>{body}</button>;
}

/**
 * Smart notices in the sidebar, compact: a row of small chips (number + icon, always visible, the most urgent first) and ONE banner
 * under it that shows each notice in full, one after the other (about 4 s each). The chip of the notice being shown is outlined.
 * Pointing at the panel pauses the rotation; pointing at a chip shows that notice. A sound plays only when something new or worse
 * shows up (that logic lives in useSmartAlerts).
 */
export function SmartAlertsPanel() {
  const { alerts, loaded, sound, toggleSound } = useSmartAlerts();
  const update = useAppUpdate();
  const urgent = alerts.filter((a) => a.tone !== 'success').length;

  const items: Notice[] = [
    ...alerts.map((a): Notice => ({ key: a.id, tone: a.tone, icon: ICON[a.id], count: shownCount(a.count), title: a.title, detail: a.detail, to: a.to })),
    ...(update ? [{ key: 'update', tone: 'success' as const, icon: Sparkles, count: null, title: 'تحديث جديد', detail: `الإصدار ${update.version} · اضغط لمعرفة الجديد`, onClick: openUpdateDialog }] : []),
  ];

  const [idx, setIdx] = useState(0);
  const [paused, setPaused] = useState(false);
  const itemsRef = useRef(items); itemsRef.current = items;
  const keys = items.map((i) => i.key).join(',');
  const at = items.length ? idx % items.length : 0;

  useEffect(() => {
    if (paused || itemsRef.current.length < 2) return;
    const cur = itemsRef.current[at];
    const t = setTimeout(() => setIdx((i) => (i + 1) % itemsRef.current.length), cur ? showFor(cur) : SHOW_MS);
    return () => clearTimeout(t);
  }, [at, paused, keys]);

  const current = items[at];

  return (
    <section aria-label="التنبيهات الذكية" className="px-3 pt-3" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <header className="mb-2 flex items-center justify-between gap-1">
        <h2 className="flex items-center gap-1.5 px-1 py-1 text-xs font-bold text-white/80">
          <Bell size={14} aria-hidden="true" />التنبيهات
          {urgent > 0 && <span className="notice-badge" aria-label={`${urgent} تنبيهات تحتاج متابعة`}>{urgent}</span>}
        </h2>
        <button type="button" onClick={toggleSound} aria-pressed={sound} title={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'} aria-label={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'}
          className="flex size-7 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-sidebar-hover hover:text-white">
          {sound ? <Volume2 size={16} /> : <VolumeX size={16} />}
        </button>
      </header>

      {items.length > 0 && current && (
        <div className="space-y-2 pb-2" aria-live="polite">
          <div className="grid grid-cols-3 gap-1.5" role="list">
            {items.map((n, i) => <div key={n.key} role="listitem"><Chip n={n} active={i === at} onHover={() => setIdx(i)} /></div>)}
          </div>
          <Banner key={current.key} n={current} />
          {items.length > 1 && (
            <div className="flex justify-center gap-1.5" aria-hidden="true">
              {items.map((n, i) => <span key={n.key} className={cn('h-1.5 rounded-full transition-all', i === at ? 'w-4 bg-white/80' : 'w-1.5 bg-white/30')} />)}
            </div>
          )}
        </div>
      )}
      {loaded && items.length === 0 && (
        <p className="flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-success/15 p-2.5 text-xs font-semibold text-emerald-100"><BadgeCheck size={16} className="shrink-0" />كل شيء تحت السيطرة</p>
      )}
    </section>
  );
}
