import { BadgeCheck, Bell, Boxes, PackageCheck, Sparkles, Truck, Users, Volume2, VolumeX, Wrench, type LucideIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppLink as Link } from '@/components/AppLink';
import { cn } from '@/lib/cn';
import { useAppUpdate } from '@/modules/updates/hooks/useAppUpdate';
import { openUpdateDialog, type AppUpdate } from '@/modules/updates/lib/updates';
import { useSmartAlerts } from '../hooks/useSmartAlerts';
import type { AlertTone, SmartAlert } from '../lib/alerts';

const ICON: Record<SmartAlert['id'], LucideIcon> = { stuck: Wrench, ready: PackageCheck, stock: Boxes, suppliers: Truck, debtors: Users };
const TONE_CLASS: Record<AlertTone, string> = { danger: 'notice-danger', warning: 'notice-warning', success: 'notice-success' };

/** Attention only: a big number on a glowing tile + a two-word label. The details live in the tooltip and on the page the card opens. */
function NoticeCard({ tone, count, icon: Icon, title, tip, to, onClick }: {
  tone: AlertTone; count: string; icon: LucideIcon; title: string; tip: string; to?: string; onClick?: () => void;
}) {
  const body = (
    <>
      <span className="notice-tile" aria-hidden="true"><span className={cn('notice-count', count.length > 3 && 'text-[13px]')}>{count}</span></span>
      <span className="min-w-0 flex-1 truncate text-xs font-extrabold">{title}</span>
      <Icon size={16} className="shrink-0 text-white/75" aria-hidden="true" />
    </>
  );
  const cls = cn('notice-card', TONE_CLASS[tone]);
  return to
    ? <Link to={to} title={tip} className={cls}>{body}</Link>
    : <button type="button" onClick={onClick} title={tip} className={cn(cls, 'w-full text-start')}>{body}</button>;
}

const shownCount = (n: number) => (n > 99 ? '99+' : String(n));

function AlertCard({ a }: { a: SmartAlert }) {
  return <NoticeCard tone={a.tone} count={shownCount(a.count)} icon={ICON[a.id]} title={a.label} tip={`${a.title} — ${a.detail}`} to={a.to} />;
}

/** The «new version» card: same look as an alert card, opens the what's-new popup. */
function UpdateCard({ u }: { u: AppUpdate }) {
  return <NoticeCard tone="success" count="جديد" icon={Sparkles} title="تحديث جديد" tip={`الإصدار ${u.version} · اضغط لمعرفة الجديد`} onClick={openUpdateDialog} />;
}

const CARD_H = 48;          // px: keep in sync with .notice-card height (3rem)
const GAP = 6;              // px: space-y-1.5
const SWAP_MS = 6_000;      // when there are more notices than room, the last slot swaps to the next one this often

/** How many cards fit in the box right now (re-measured when the window or the sidebar changes). */
function useFit(ref: React.RefObject<HTMLDivElement | null>): number {
  const [fit, setFit] = useState(3);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setFit(Math.max(1, Math.floor((el.clientHeight + GAP) / (CARD_H + GAP))));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return fit;
}

type PanelNotice = { key: string; node: React.ReactNode };

/** Smart notices in the sidebar. They stay on screen all the time, never cut off and never scroll: the most urgent ones are pinned, and if there is room for fewer cards than there are notices, the LAST slot swaps between the rest. A sound plays only when something new or worse shows up. */
export function SmartAlertsPanel() {
  const { alerts, loaded, sound, toggleSound } = useSmartAlerts();
  const update = useAppUpdate();
  const urgent = alerts.filter((a) => a.tone !== 'success').length;

  const items: PanelNotice[] = [
    ...alerts.map((a) => ({ key: a.id, node: <AlertCard a={a} /> })),
    ...(update ? [{ key: 'update', node: <UpdateCard u={update} /> }] : []),
  ];

  const boxRef = useRef<HTMLDivElement>(null);
  const fit = useFit(boxRef);
  const overflow = items.length > fit;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!overflow) return;
    const t = setInterval(() => setTick((n) => n + 1), SWAP_MS);
    return () => clearInterval(t);
  }, [overflow]);

  const pinned = overflow ? items.slice(0, fit - 1) : items;
  const rest = overflow ? items.slice(fit - 1) : [];
  const swapping = rest.length > 0 ? rest[tick % rest.length] : undefined;
  const visible = swapping ? [...pinned, swapping] : pinned;

  return (
    <section aria-label="التنبيهات الذكية" className="flex min-h-0 flex-1 flex-col px-3 pt-3">
      <header className="mb-2 flex items-center justify-between gap-1">
        <h2 className="flex items-center gap-1.5 px-2 py-1 text-xs font-bold text-white/80">
          <Bell size={14} aria-hidden="true" />التنبيهات
          {urgent > 0 && <span className="notice-badge" aria-label={`${urgent} تنبيهات تحتاج متابعة`}>{urgent}</span>}
        </h2>
        <button type="button" onClick={toggleSound} aria-pressed={sound} title={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'} aria-label={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'}
          className="flex size-7 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-sidebar-hover hover:text-white">
          {sound ? <Volume2 size={16} /> : <VolumeX size={16} />}
        </button>
      </header>

      <div ref={boxRef} className="min-h-0 flex-1 space-y-1.5 overflow-hidden pb-2" role="list" aria-live="polite">
        {visible.map((n) => <div key={n.key} role="listitem" className={n === swapping ? 'animate-[notice-swap_0.35s_ease-out]' : undefined}>{n.node}</div>)}
        {loaded && items.length === 0 && (
          <p className="flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-success/15 p-2.5 text-xs font-semibold text-emerald-100"><BadgeCheck size={16} className="shrink-0" />كل شيء تحت السيطرة</p>
        )}
      </div>
    </section>
  );
}
