import { BadgeCheck, Bell, ChevronLeft, PackageCheck, Sparkles, Users, Volume2, VolumeX, Wrench, type LucideIcon } from 'lucide-react';
import { AppLink as Link } from '@/components/AppLink';
import { cn } from '@/lib/cn';
import { useAppUpdate } from '@/modules/updates/hooks/useAppUpdate';
import { openUpdateDialog, type AppUpdate } from '@/modules/updates/lib/updates';
import { useSmartAlerts } from '../hooks/useSmartAlerts';
import type { AlertTone, SmartAlert } from '../lib/alerts';

const ICON: Record<SmartAlert['id'], LucideIcon> = { stuck: Wrench, ready: PackageCheck, debtors: Users };
const TONE_CLASS: Record<AlertTone, string> = { danger: 'notice-danger', warning: 'notice-warning', success: 'notice-success' };

/** Big number on a glowing tile + one bold line + a detail line that wraps (never cut off). Red cards pulse and shimmer. */
function NoticeCard({ tone, count, icon: Icon, title, detail, urgent, to, onClick }: {
  tone: AlertTone; count: string; icon: LucideIcon; title: string; detail: string; urgent?: boolean; to?: string; onClick?: () => void;
}) {
  const body = (
    <>
      <span className="notice-tile" aria-hidden="true"><span className={cn('notice-count', count.length > 3 && 'text-[13px]')}>{count}</span></span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1 text-xs leading-5 font-extrabold"><Icon size={13} className="shrink-0 opacity-90" aria-hidden="true" /><span className="truncate">{title}</span></span>
        <span className="line-clamp-2 text-[11px] leading-4 text-white/80">{detail}</span>
      </span>
      {urgent && <span className="notice-urgent">عاجل</span>}
      <ChevronLeft size={14} className="notice-chevron shrink-0 text-white/60" aria-hidden="true" />
    </>
  );
  const cls = cn('notice-card group', TONE_CLASS[tone]);
  const tip = `${title} — ${detail}`;
  return to
    ? <Link to={to} title={tip} className={cls}>{body}</Link>
    : <button type="button" onClick={onClick} title={tip} className={cn(cls, 'w-full text-start')}>{body}</button>;
}

const shownCount = (n: number) => (n > 99 ? '99+' : String(n));

function AlertCard({ a }: { a: SmartAlert }) {
  return <NoticeCard tone={a.tone} count={shownCount(a.count)} icon={ICON[a.id]} title={a.label} detail={a.detail} urgent={a.tone === 'danger'} to={a.to} />;
}

/** The «new version» card: same look as an alert card, opens the what's-new popup. */
function UpdateCard({ u }: { u: AppUpdate }) {
  return <NoticeCard tone="success" count="جديد" icon={Sparkles} title="تحديث جديد متاح" detail={`الإصدار ${u.version} · اضغط لمعرفة الجديد`} onClick={openUpdateDialog} />;
}

/** Smart notices in the sidebar. They stay on screen all the time (most urgent first); the list scrolls if the window is short. A sound plays only when something new or worse shows up. */
export function SmartAlertsPanel() {
  const { alerts, loaded, sound, toggleSound } = useSmartAlerts();
  const update = useAppUpdate();
  const urgent = alerts.filter((a) => a.tone !== 'success').length;
  const empty = alerts.length === 0 && !update;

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

      <div className="notice-scroll min-h-0 flex-1 space-y-2 overflow-y-auto pb-2" role="list" aria-live="polite">
        {alerts.map((a) => <div key={a.id} role="listitem"><AlertCard a={a} /></div>)}
        {update && <div role="listitem"><UpdateCard u={update} /></div>}
        {loaded && empty && (
          <p className="flex items-center gap-2 rounded-xl border border-emerald-400/30 bg-success/15 p-2.5 text-xs font-semibold text-emerald-100"><BadgeCheck size={16} className="shrink-0" />كل شيء تحت السيطرة، لا توجد تنبيهات</p>
        )}
      </div>
    </section>
  );
}
