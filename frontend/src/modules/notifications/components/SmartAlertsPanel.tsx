import { BadgeCheck, Bell, Boxes, ChevronLeft, PackageCheck, Sparkles, Truck, Users, Volume2, VolumeX, Wrench, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { AppLink as Link } from '@/components/AppLink';
import { cn } from '@/lib/cn';
import { useAppUpdate } from '@/modules/updates/hooks/useAppUpdate';
import { useUpdateState } from '@/modules/updates/hooks/useUpdateState';
import { openUpdateDialog } from '@/modules/updates/lib/updates';
import { useSmartAlerts } from '../hooks/useSmartAlerts';
import type { AlertTone, SmartAlert } from '../lib/alerts';

const ICON: Record<SmartAlert['id'], LucideIcon> = { stuck: Wrench, ready: PackageCheck, stock: Boxes, suppliers: Truck, debtors: Users };
const TONE_CLASS: Record<AlertTone, string> = { danger: 'nt-danger', warning: 'nt-warning', success: 'nt-success' };

const SHOW_MS = 6_500;           // how long each notice stays in the banner (a little longer for long text, see showFor)
const SHOW_MAX_MS = 11_000;

/** One notice, whatever it comes from (an alert or the «new version» card). */
interface Notice {
  key: string; tone: AlertTone; icon: LucideIcon;
  count: string | null;          // number on the chip; null = no number (the update)
  title: string; detail: string; to?: string; onClick?: () => void;
}

const shownCount = (n: number) => (n > 99 ? '99+' : String(n));
const showFor = (n: Notice): number => Math.min(SHOW_MAX_MS, SHOW_MS + Math.max(0, n.title.length + n.detail.length - 30) * 70);

/** Circular ball of the carousel. `off` = its distance from the centre ball (0 = centre, ±1 = next to it, ±2 = hidden, waiting to slide in). */
function Ball({ n, off, jump, onPick }: { n: Notice; off: number; jump: boolean; onPick: () => void }) {
  const Icon = n.icon;
  const style = { '--off': off, transition: jump ? 'none' : undefined } as CSSProperties;
  return (
    <button type="button" onClick={onPick} onFocus={onPick} style={style} tabIndex={Math.abs(off) > 1 ? -1 : 0}
      data-off={Math.abs(off) > 1.5 ? 'far' : off === 0 ? 'center' : 'side'}
      className={cn('notice-ball', TONE_CLASS[n.tone])}
      title={`${n.title} — ${n.detail}`} aria-label={`${n.title}. ${n.detail}`} aria-current={off === 0 ? 'true' : undefined}>
      {n.count !== null ? <span className="notice-ball-count">{n.count}</span> : null}
      <Icon size={n.count !== null ? 11 : 18} className="opacity-85" aria-hidden="true" />
    </button>
  );
}

/** The full text of one notice: what it is + the detail line. Pressing it opens what it is about. */
function Banner({ n, onNavigate }: { n: Notice; onNavigate?: () => void }) {
  const Icon = n.icon;
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 block text-xs font-extrabold leading-snug">{n.title}</span>
        <span className="mt-0.5 line-clamp-2 block text-[11px] font-medium leading-snug text-white/80">{n.detail}</span>
      </span>
      <Icon size={18} className="shrink-0 text-white/75" aria-hidden="true" />
    </>
  );
  const cls = cn('notice-banner', TONE_CLASS[n.tone], 'motion-safe:animate-[notice-swap_0.35s_ease-out]');
  return n.to ? <Link to={n.to} onClick={onNavigate} className={cls}>{body}</Link> : <button type="button" onClick={n.onClick} className={cls}>{body}</button>;
}


/** Tinted 44px icon tiles of the full alerts view — one quiet colour per kind of notice. */
const TILE: Record<string, { bg: string; fg: string }> = {
  stuck: { bg: '#2a1718', fg: '#f87171' }, ready: { bg: '#2a1d10', fg: '#fb923c' },
  stock: { bg: '#29220d', fg: '#facc15' }, suppliers: { bg: '#10222e', fg: '#38bdf8' },
  debtors: { bg: '#211b33', fg: '#a78bfa' }, update: { bg: '#0f2a1e', fg: '#34d399' },
};

/** One row of the full alerts view: tinted tile, bold title, muted detail, chevron — hairlines between rows, no cards. */
function AlertRow({ n, onNavigate }: { n: Notice; onNavigate?: () => void }) {
  const Icon = n.icon;
  const tile = TILE[n.key] ?? TILE.update!;
  const body = (
    <>
      <span className="grid size-11 shrink-0 place-items-center rounded-[13px]" style={{ background: tile.bg, color: tile.fg }} aria-hidden="true"><Icon size={21} /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[17px] font-extrabold leading-snug text-[#f4f6f8]">{n.title}</span>
        <span className="mt-[3px] block text-[13px] leading-snug text-[#9aa7b4]">{n.detail}</span>
      </span>
      <ChevronLeft size={18} className="shrink-0 text-[#64748b]" aria-hidden="true" />
    </>
  );
  const cls = 'flex w-full items-center gap-[13px] border-b border-[#20272f] px-0.5 py-4 text-start transition-colors last:border-b-0 hover:bg-white/[0.03]';
  return n.to ? <Link to={n.to} onClick={onNavigate} className={cls}>{body}</Link> : <button type="button" onClick={n.onClick} className={cls}>{body}</button>;
}

/**
 * Smart notices in the sidebar: ONE row of round balls that slide sideways like a carousel (the most urgent first). The ball that reaches
 * the middle is enlarged and its full details show right under it (pressing the details opens what it is about). The row advances by itself
 * (about 6-11 s per notice, longer for longer text); pressing a ball, swiping the row, or tabbing to a ball brings it to the middle. Pointing at the panel pauses it.
 * A sound plays only when something new or worse shows up (that logic lives in useSmartAlerts).
 */
export function SmartAlertsPanel({ full = false, onNavigate, onOpen, onClose }: { full?: boolean; onNavigate?: () => void; onOpen?: () => void; onClose?: () => void } = {}) {
  const { alerts, loaded, error, retry, sound, toggleSound } = useSmartAlerts();
  const update = useAppUpdate();
  const up = useUpdateState();
  const urgent = alerts.filter((a) => a.tone !== 'success').length;

  const items: Notice[] = [
    ...alerts.map((a): Notice => ({ key: a.id, tone: a.tone, icon: ICON[a.id], count: shownCount(a.count), title: a.title, detail: a.detail, to: a.to })),
    ...(update ? [{
      key: 'update', tone: 'success' as const, icon: Sparkles, onClick: openUpdateDialog,
      count: up.phase === 'downloading' ? `${up.pct}%` : null,
      title: up.phase === 'ready' ? 'التحديث جاهز للتثبيت' : up.phase === 'downloading' ? 'جارٍ تنزيل التحديث' : 'تحديث جديد',
      detail: up.phase === 'ready' ? `الإصدار ${update.version} · اضغط للتثبيت الآن` : up.phase === 'downloading' ? `الإصدار ${update.version} · ${up.pct}% · يكتمل في الخلفية` : `الإصدار ${update.version} · اضغط لعرض التفاصيل`,
    }] : []),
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

  // Distance of each ball from the middle, going round the loop the short way (so the row keeps sliding in one direction).
  const n = items.length;
  const offsetOf = (i: number) => { let d = i - at; if (d > n / 2) d -= n; else if (d < -n / 2) d += n; return d; };
  // A ball that wraps from one end to the other jumps without sliding across the others.
  const prevOff = useRef<Record<string, number>>({});
  const offs = items.map((it, i) => ({ it, i, off: offsetOf(i) }));
  useEffect(() => { prevOff.current = Object.fromEntries(offs.map((o) => [o.it.key, o.off])); });

  const go = (delta: number) => { if (n > 1) setIdx((((at + delta) % n) + n) % n); };
  const swipe = useRef<{ x: number; moved: boolean } | null>(null);

  return (
    <section aria-label="التنبيهات" data-alerts-full={full || undefined} className={full ? "mx-auto min-h-full w-full max-w-3xl bg-[#101418] px-5 py-5 text-[#f4f6f8]" : "px-3 pt-3"} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}>
      <header className={full ? "flex items-center justify-between gap-3 border-b border-[#242c35] pb-4" : "mb-2 flex items-center justify-between gap-1"}>
        {full ? (
          <div>
            <div dir="ltr" className="text-start text-xs font-extrabold tracking-[2px] text-[#f59e0b]">FIX MANAGER</div>
            <h2 className="mt-[3px] text-[29px] font-black leading-tight text-[#f4f6f8]">التنبيهات</h2>
          </div>
        ) : (
          <h2 className="flex items-center gap-1.5 px-1 py-1 text-xs font-bold text-white/80" onClick={onOpen} role={onOpen ? "button" : undefined}>
            <Bell size={14} aria-hidden="true" />التنبيهات
            {urgent > 0 && <span className="notice-badge" aria-label={`تنبيهات تحتاج إلى متابعة: ${urgent}`}>{urgent}</span>}
          </h2>
        )}
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={toggleSound} aria-pressed={sound} title={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'} aria-label={sound ? 'إيقاف أصوات البرنامج' : 'تشغيل أصوات البرنامج'}
            className={full ? "flex size-10 items-center justify-center rounded-full border border-[#2b3540] text-[#cbd5e1] transition-colors hover:bg-white/[0.04]" : "flex size-7 items-center justify-center rounded-md text-white/70 transition-colors hover:bg-sidebar-hover hover:text-white"}>
            {sound ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>
          {full && onClose && (
            <button type="button" onClick={onClose} aria-label="إغلاق التنبيهات"
              className="flex size-10 items-center justify-center rounded-full border border-[#2b3540] text-xl leading-none text-[#cbd5e1] transition-colors hover:bg-white/[0.04]">×</button>
          )}
        </div>
      </header>

      {full && items.length > 0 && <div>{items.map(item => <AlertRow key={item.key} n={item} onNavigate={onNavigate} />)}</div>}
      {!full && items.length > 0 && current && (
        <div className="pb-2" aria-live="polite">
          <div className="notice-orbit" role="group" aria-label="التنبيهات"
            onPointerDown={(e) => { swipe.current = { x: e.clientX, moved: false }; }}
            onPointerUp={(e) => { const w = swipe.current; swipe.current = null; if (w && Math.abs(e.clientX - w.x) > 24) go(e.clientX < w.x ? 1 : -1); }}
            onPointerCancel={() => { swipe.current = null; }}
            onKeyDown={(e) => { if (e.key === 'ArrowLeft') go(1); else if (e.key === 'ArrowRight') go(-1); }}>
            {offs.map(({ it, i, off }) => {
              const before = prevOff.current[it.key];
              return <Ball key={it.key} n={it} off={off} jump={before !== undefined && Math.abs(off - before) > 1.5} onPick={() => setIdx(i)} />;
            })}
          </div>
          <Banner key={current.key} n={current} />
        </div>
      )}
      {error && items.length === 0 && (
        <div role="alert" className={full ? "py-5 text-[15px] font-bold text-[#fca5a5]" : "rounded-xl border border-red-400/30 bg-danger/15 p-2.5 text-xs font-semibold text-red-100"}>
          <p>تعذّر تحميل التنبيهات.</p>
          <button type="button" onClick={retry} className="mt-1 underline">إعادة المحاولة</button>
        </div>
      )}
      {loaded && !error && items.length === 0 && (
        <p className={full ? "flex items-center gap-3 py-5 text-[15px] font-bold text-[#cbd5e1]" : "flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-success/15 p-2.5 text-xs font-semibold text-emerald-100"}><BadgeCheck size={full ? 20 : 16} className={full ? "shrink-0 text-[#34d399]" : "shrink-0"} />لا توجد تنبيهات تحتاج إلى متابعة.</p>
      )}
    </section>
  );
}
