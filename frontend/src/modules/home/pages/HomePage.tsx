import { itemLabel } from '@/lib/itemName';
import { AlertTriangle, Boxes, CalendarDays, ChevronLeft, ChevronRight, Coins, Wallet, Truck, Users } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { AppLink as Link } from '@/components/AppLink';
import { monthQuery } from '@/modules/devices/lib/highlight';
import { StatusBadge } from '@/components/StatusBadge';
import { SyncActivityDot } from '@/components/SyncActivityDot';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/dates';
import { formatEgp } from '@/lib/money';
import { useIsManager } from '@/modules/auth/role';
import { backupIsStale, daysSince } from '@/modules/settings/lib/backupForm';
import { DuplicateBanner } from '@/modules/sync/components/DuplicateBanner';
import { SyncAttention, SyncHeadlineMismatch } from '@/modules/sync/components/SyncSafetyNotices';
import { ConflictChoicePopup } from '@/modules/sync/components/ConflictChoicePopup';
import { useDashboard } from '../hooks/useDashboard';
import { monthLabel, shiftMonth } from '../lib/months';
import { ErrorState } from '@/components/ErrorState';
import { useFeature } from '@/modules/license/hooks/useLicense';
import { FeatureLocked } from '@/modules/license/components/FeatureLocked';

/** How far back the month picker goes. */
const MAX_MONTHS_BACK = 36;

const tile = 'flex flex-col gap-1 rounded-xl border border-border bg-card px-4 py-3 text-start shadow-[0_1px_2px_rgba(16,24,40,0.04)] transition-colors hover:border-primary/60';

/** `now` marks a figure that is "right now" (a balance), shown next to the title while an older month is on screen. */
function Tile({ to, icon, title, value, tone, sub, now }: { to: string; icon: ReactNode; title: string; value: string; tone?: string; sub?: string; now?: boolean }) {
  return (
    <Link to={to} className={tile} aria-label={`${title}: ${value}`}>
      <span className="flex items-center gap-2 text-xs text-muted">{icon}{title}{now && <span className="rounded bg-primary-soft px-1.5 py-0.5 text-[10px] font-bold text-primary">الآن</span>}</span>
      <span className={cn('text-xl font-extrabold', tone)}>{value}</span>
      {sub && <span className="text-xs text-muted">{sub}</span>}
    </Link>
  );
}

/** `badge` sits right after the title (between the title and the «عرض الكل» link). */
function Section({ title, to, linkLabel, badge, children }: { title: string; to?: string; linkLabel?: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <Card className="overflow-hidden">
      <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2 className="font-bold">{title}</h2>
          {badge}
        </div>
        {to && <Link to={to} className="shrink-0 text-sm font-semibold text-primary hover:underline">{linkLabel ?? 'عرض الكل'}</Link>}
      </div>
      {children}
    </Card>
  );
}

export function HomePage() {
  const isManager = useIsManager();
  const shortagesAllowed = useFeature('shortages');
  const [month, setMonth] = useState<string | undefined>(undefined);   // undefined = the current month
  const q = useDashboard(month);
  const d = q.data;
  const [currentKey, setCurrentKey] = useState<string | null>(null);   // "this month" as the server sees it (Cairo calendar)
  if (d?.month.isCurrent && d.month.key !== currentKey) setCurrentKey(d.month.key);

  if (q.isError) return <ErrorState title="تعذّر تحميل الصفحة الرئيسية." error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  if (!d) return <p className="p-10 text-center text-muted">جارٍ التحميل…</p>;

  const r = d.repairs;
  const viewing = d.month;
  const canGoBack = currentKey !== null && shiftMonth(viewing.key, -1) >= shiftMonth(currentKey, -MAX_MONTHS_BACK);
  const goBack = () => setMonth(shiftMonth(viewing.key, -1));
  const goForward = () => { const n = shiftMonth(viewing.key, 1); setMonth(n === currentKey ? undefined : n); };
  const empty = d.stock.distinctItems === 0 && r.inRepair + r.ready + r.delivered + r.failed === 0;

  return (
    <div className={cn('space-y-5', q.isPlaceholderData && 'opacity-60 transition-opacity')}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="flex items-center gap-2 text-2xl font-extrabold">الرئيسية<SyncActivityDot peer="الهاتف" /></h1>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1 rounded-lg border border-border bg-card px-1 py-1" role="group" aria-label="اختيار الشهر">
            <button type="button" onClick={goBack} disabled={!canGoBack} aria-label="الشهر السابق" className="rounded-md p-1.5 hover:bg-primary-soft/60 disabled:opacity-30"><ChevronRight size={16} /></button>
            <span className="min-w-28 text-center text-sm font-bold">{monthLabel(viewing.key)}</span>
            <button type="button" onClick={goForward} disabled={viewing.isCurrent} aria-label="الشهر التالي" className="rounded-md p-1.5 hover:bg-primary-soft/60 disabled:opacity-30"><ChevronLeft size={16} /></button>
          </div>
          <span className="text-sm text-muted">{formatDate(d.generatedAt)}</span>
        </div>
      </div>

      {!viewing.isCurrent && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/40 bg-primary-soft/50 px-4 py-3 text-sm">
          <span className="font-semibold text-primary">تعرض الآن شهر {monthLabel(viewing.key)}: الأجهزة والديون والأرباح تخصّ هذا الشهر. الدرج والمخزون والموردون أرصدة الآن.</span>
          <button type="button" onClick={() => setMonth(undefined)} className="font-bold text-primary underline">العودة للشهر الحالي</button>
        </div>
      )}

      {isManager && !empty && backupIsStale(d.lastBackupAt) && (
        <Link to="/settings" role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/50 bg-warning-soft px-4 py-3 text-sm font-semibold text-warning hover:border-warning">
          <span>{d.lastBackupAt === null ? 'لم تُنشئ نسخة احتياطية لبياناتك بعد.' : `آخر نسخة احتياطية كانت منذ ${daysSince(d.lastBackupAt)} يوم.`}</span>
          <span className="underline">إنشاء نسخة الآن</span>
        </Link>
      )}

      {empty && (
        <Card className="border-primary/40 bg-primary-soft/40 p-5 text-sm">
          <p className="font-bold text-primary">مرحبًا بك. لا توجد بيانات بعد.</p>
          <p className="mt-1 text-muted">ابدأ بإيداع في الدرج من <Link to="/capital" className="font-semibold text-primary underline">الدرج</Link>، وأضف أصناف <Link to="/inventory" className="font-semibold text-primary underline">المخزون</Link>، وبعدها سجّل أول عملية <Link to="/repairs" className="font-semibold text-primary underline">صيانة</Link>.</p>
        </Card>
      )}

      {/* the same repair entered on both devices: he decides, nothing is folded behind his back */}
      <ConflictChoicePopup /><DuplicateBanner />
      <SyncAttention />
      <SyncHeadlineMismatch />

      <div className={cn('grid grid-cols-2 gap-3', isManager ? 'lg:grid-cols-5' : 'lg:grid-cols-3')}>
        {isManager && <Tile to="/capital" icon={<Wallet size={14} />} title="الدرج" value={formatEgp(d.treasury.capital)} tone={d.treasury.capital < 0 ? 'text-danger' : undefined} now={!viewing.isCurrent} />}
        {isManager && <Tile to="/profits" icon={<Coins size={14} />} title={viewing.isCurrent ? 'الأرباح' : `أرباح ${monthLabel(viewing.key)}`} value={formatEgp(viewing.isCurrent ? d.treasury.profit : d.treasury.monthProfit)} tone="text-success" />}
        <Tile to="/inventory" icon={<Boxes size={14} />} title="قيمة المخزون" value={formatEgp(d.stock.inventoryValue)} now={!viewing.isCurrent} />
        <Tile to="/customers?owing=1" icon={<Users size={14} />} title="متبقي عند العملاء" value={formatEgp(r.outstanding)} tone={r.outstanding > 0 ? 'text-warning' : undefined} />
        <Tile to="/suppliers?owing=1" icon={<Truck size={14} />} title="مستحقات الموردين" value={formatEgp(d.suppliers.outstanding)} tone={d.suppliers.outstanding > 0 ? 'text-warning' : undefined} sub={d.suppliers.owingCount ? `${d.suppliers.owingCount} مورد` : undefined} now={!viewing.isCurrent} />
      </div>

      <Section
        title="الصيانة" to="/repairs"
        badge={<span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary-soft px-2.5 py-0.5 text-xs font-bold text-primary" title={`الأعداد تخص الأجهزة التي استُلمت في ${viewing.isCurrent ? 'هذا الشهر' : monthLabel(viewing.key)} فقط، وقد يكون في قسم الصيانة أجهزة أقدم`}><CalendarDays size={13} aria-hidden="true" />{viewing.isCurrent ? 'هذا الشهر' : monthLabel(viewing.key)}</span>}
      >
        <div className="grid grid-cols-2 divide-x divide-x-reverse divide-border sm:grid-cols-4">
          {([['in_repair', r.inRepair, false], ['ready', r.ready, false], ['delivered', r.delivered, false], ['delivered', r.failed, true]] as const).map(([st, n, failed]) => (
            <Link key={failed ? 'failed' : st} to={`/repairs?status=${st}&${monthQuery(viewing, st === 'delivered' ? failed : undefined)}`} className="flex flex-col items-center gap-2 px-3 py-4 hover:bg-primary-soft/40" aria-label={`عمليات ${failed ? 'تعذّر الإصلاح' : st}: ${n}`}>
              <span className={cn('text-3xl font-extrabold', failed && n > 0 && 'text-danger')}>{n}</span><StatusBadge status={st} failed={failed} />
            </Link>
          ))}
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-1 border-t border-border px-4 py-3 text-sm text-muted">
          <span>{viewing.isCurrent ? 'اليوم' : 'الشهر'}: استلمت <strong className="text-foreground">{viewing.isCurrent ? r.receivedToday : d.activity.received}</strong></span>
          <span>سلّمت <strong className="text-foreground">{viewing.isCurrent ? r.deliveredToday : d.activity.delivered}</strong></span>
          <span>حصّلت <strong className="text-success">{formatEgp(viewing.isCurrent ? r.collectedToday : d.activity.collected)}</strong></span>
        </div>
        {!viewing.isCurrent && (
          <p className="border-t border-border px-4 py-2 text-xs text-muted">
            الأعداد بالأعلى = أجهزة استُلمت في {monthLabel(viewing.key)} وحالتها الآن، فقد يزيد «تم التسليم» عن «سلّمت» لأن بعضها سُلّم في شهر لاحق. «سلّمت» = ما سُلّم خلال هذا الشهر فعلاً.
          </p>
        )}
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="تنبيهات المخزون" to="/inventory?status=low" linkLabel="فتح المخزون">
          {shortagesAllowed === false ? (
            <div className="p-4"><FeatureLocked feature="shortages" /></div>
          ) : d.alerts.length === 0 ? <p className="p-6 text-center text-sm text-muted">لا توجد نواقص</p> : (
            <ul className="divide-y divide-border">
              {d.alerts.map((a) => (
                <li key={a.itemId}>
                  <Link to={`/inventory?q=${encodeURIComponent(itemLabel(a.name, a.brand))}`} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-primary-soft/40">
                    <span className="flex items-center gap-2 font-semibold"><AlertTriangle size={15} className={a.stockStatus === 'out' ? 'text-danger' : 'text-warning'} />{itemLabel(a.name, a.brand)}</span>
                    <span className={cn('text-sm font-bold', a.stockStatus === 'out' ? 'text-danger' : 'text-warning')}>{a.stockStatus === 'out' ? 'نافد' : `باقي ${a.quantity}`}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="عملاء عليهم مبالغ" to="/customers?owing=1">
          {d.debtors.length === 0 ? <p className="p-6 text-center text-sm text-muted">لا توجد مبالغ متبقية عند العملاء</p> : (
            <ul className="divide-y divide-border">
              {d.debtors.map((c) => (
                <li key={c.customerId}>
                  <Link to={`/customers?q=${encodeURIComponent(c.name)}`} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-primary-soft/40">
                    <span className="font-semibold">{c.name}<span className="ms-2 text-xs font-normal text-muted">{c.repairsCount} عملية</span></span>
                    <span className="text-sm font-bold text-warning">{formatEgp(c.outstanding)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <Section title="آخر العمليات" to="/repairs">
        {d.recent.length === 0 ? <p className="p-6 text-center text-sm text-muted">لا توجد عمليات صيانة بعد</p> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-sm">
              <tbody className="divide-y divide-border">
                {d.recent.map((x) => (
                  <tr key={x.id} className="hover:bg-primary-soft/40">
                    <td className="px-4 py-2.5"><Link to={`/repairs?open=${x.id}`} className="font-bold text-primary ltr hover:underline">{x.deviceCode}</Link></td>
                    <td className="px-3 py-2.5">{x.device}</td>
                    <td className="px-3 py-2.5 text-muted">{x.customerName ?? '—'}</td>
                    <td className="px-3 py-2.5"><StatusBadge status={x.status} failed={x.isFailed} /></td>
                    <td className="px-3 py-2.5 font-semibold">{formatEgp(x.total)}</td>
                    <td className={cn('px-3 py-2.5 font-bold', x.remaining > 0 ? 'text-warning' : 'text-muted')}>{x.remaining > 0 ? `متبقي ${formatEgp(x.remaining)}` : 'مدفوع'}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-xs text-muted">{formatDate(x.receivedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}
