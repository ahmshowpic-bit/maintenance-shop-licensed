import { BarChart3, Boxes, Coins, Hammer, Home, Lock, LogIn, ShieldCheck, UserRound, Wallet, Settings, Truck, Users, Wrench, type LucideIcon } from 'lucide-react';
import type { LoginResult } from '@shared/types/staff';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { settingsApi } from '@/api/settings';
import { reportsApi } from '@/api/reports';
import { onSessionLost } from '@/api/client';
import { AppLink } from '@/components/AppLink';
import { installRewardSounds } from '@/modules/feedback/lib/installRewardSounds';
import { cn } from '@/lib/cn';
import { userErrorText } from '@/lib/userError';
import { SecurityAlert } from '@/modules/auth/components/SecurityAlert';
import { ShiftSummaryDialog } from '@/modules/auth/components/ShiftSummaryDialog';
import { isBlockedFor, MANAGER_ACTOR, ROLE_LABEL, RoleContext, TECHNICIAN_BLOCKED, type Actor, type Role } from '@/modules/auth/role';
import { useIdleLock } from '@/modules/auth/useIdleLock';
import { SmartAlertsPanel } from '@/modules/notifications/components/SmartAlertsPanel';
import { LicenseBanner } from '@/modules/license/components/LicenseBanner';
import { useLicense } from '@/modules/license/hooks/useLicense';
import { gateOpen, type LicenseGateName } from '@shared/types/license';
import { UpdateNotice } from '@/modules/updates/components/UpdateNotice';
import { LockScreen } from '@/modules/settings/components/LockScreen';
import { useSettings } from '@/modules/settings/hooks/useSettings';
import { DEFAULT_SHOP_NAME } from '@/modules/settings/lib/pinForm';
import { FundShortfallHost } from '@/modules/treasury/components/FundShortfallHost';
import { GlobalHotkeys } from './GlobalHotkeys';
import { QuickActionsProvider } from './QuickActions';
import { ShortcutsDialog } from './ShortcutsDialog';
import { ConflictBanner } from '@/modules/sync/components/ConflictBanner';

/** The PC app's own boot frame: the window's own background (nothing painted over it) with one short status line,
 *  so the app opens on the surface the interface draws on. No branded splash, no progress bar, and no colour flash
 *  between the window opening and the interface drawing. */
const StartupLoading = () => (
  <div className="flex h-full items-center justify-center text-sm font-semibold text-muted" role="status">جارٍ فتح البرنامج…</div>
);

const NAV: Array<{ to: string; label: string; icon: LucideIcon; feature?: LicenseGateName }> = [
  { to: '/', label: 'الرئيسية', icon: Home },
  { to: '/tools', label: 'الأدوات', icon: Hammer, feature: 'inventory' },
  { to: '/inventory', label: 'المخزون', icon: Boxes, feature: 'inventory' },
  { to: '/repairs', label: 'الصيانة', icon: Wrench, feature: 'maintenance' },
  { to: '/customers', label: 'العملاء', icon: Users, feature: 'customers' },
  { to: '/suppliers', label: 'الموردين', icon: Truck, feature: 'suppliers' },
  { to: '/capital', label: 'الدرج', icon: Wallet, feature: 'treasury' },
  { to: '/profits', label: 'الأرباح', icon: Coins, feature: 'profits' },
  { to: '/reports', label: 'التقارير', icon: BarChart3, feature: 'reports' },
  { to: '/settings', label: 'الإعدادات', icon: Settings },
];

/** Sidebar on the right (RTL), content on the left. */
export function AppLayout() {
  const shop = useSettings();
  const license = useLicense();
  const shopName = shop.data?.shopName || DEFAULT_SHOP_NAME;
  const pinEnabled = shop.data?.pinEnabled ?? false;
  // role for this session: null = locked. 'manager' enters with the PIN, 'technician' enters without it (restricted).
  // While the lock is off everyone is a manager, so turning it on in Settings does not lock you out mid-work.
  const qc = useQueryClient();
  const [actor, setActor] = useState<Actor | null>(null);
  const [alert, setAlert] = useState<LoginResult['alert']>(null);        // wrong-PIN attempts since the manager's last login (shown once)
  const [summaryOpen, setSummaryOpen] = useState(false);
  const role: Role | null = actor?.role ?? null;
  const [helpOpen, setHelpOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const { pathname } = useLocation();
  const [bootReady, setBootReady] = useState(false);
  useEffect(() => { if (!shop.data || bootReady) return; void qc.prefetchQuery({ queryKey: ['dashboard', 'current'], queryFn: () => reportsApi.dashboard() }).catch(() => undefined).then(() => setBootReady(true)); }, [shop.data, bootReady, qc]);
  useEffect(() => { if (shop.data && !shop.data.pinEnabled) setActor((a) => a ?? MANAGER_ACTOR); }, [shop.data]);

  /** Ends the session on the server, forgets what the last person saw, and shows the lock screen. */
  const doLock = useCallback(async () => {
    setSummaryOpen(false);
    try { await settingsApi.logout(); } catch { /* locking must work even if the local service is unreachable */ }
    setActor(null); setAlert(null);
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'settings' });
  }, [qc]);
  const requestLock = useCallback(() => setSummaryOpen(true), []);           // a short «today» summary first, then the lock
  useEffect(() => onSessionLost(() => { setActor(null); setAlert(null); }), []);   // program restarted / PIN changed / technician switched off
  useIdleLock(shop.data?.autoLockMinutes ?? 0, pinEnabled && actor !== null, () => { void doLock(); });
  useEffect(() => installRewardSounds(), []);
  useEffect(() => { document.title = shopName; }, [shopName]);        // Electron shows the page title in the window's title bar

  if (!shop.data && shop.isError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-background p-6 text-center">
        <p role="alert" className="font-semibold text-danger">تعذّر بدء البرنامج.</p>
        <p className="max-w-md text-sm leading-6 text-muted">{userErrorText(shop.error, 'تعذّر الاتصال بخدمة البرنامج. أعد تشغيل البرنامج وحاول مرة أخرى.')}</p>
        <button type="button" disabled={shop.isFetching} onClick={() => void shop.refetch()}
          className="rounded-lg bg-primary px-4 py-2 text-sm font-bold text-white disabled:opacity-60">
          {shop.isFetching ? 'جارٍ إعادة المحاولة…' : 'إعادة المحاولة'}
        </button>
      </div>
    );
  }
  if (!shop.data) return <StartupLoading />;
  if (pinEnabled && role === null) return <LockScreen shopName={shopName} onUnlock={(a, al) => { setActor(a); setAlert(al); }} allowGuest />;
  if (!bootReady) return <StartupLoading />;
  const current: Role = role ?? 'manager';
  const modeLabel = current === 'manager' ? ROLE_LABEL.manager : actor && actor.name !== 'فني' ? `فني: ${actor.name}` : ROLE_LABEL.technician;
  if (isBlockedFor(current, pathname)) return <Navigate to="/" replace />;
  const nav = current === 'technician' ? NAV.filter((n) => !TECHNICIAN_BLOCKED.some((p) => p === n.to)) : NAV;

  return (
    <RoleContext.Provider value={current}>
    <QuickActionsProvider>
    <div className="flex h-full">
      <aside className="flex w-44 shrink-0 flex-col overflow-hidden bg-sidebar text-white" aria-label="التنقل الرئيسي">
        <div className="flex items-center gap-2.5 px-4 py-5 text-base font-extrabold whitespace-nowrap"><Wrench size={20} className="shrink-0" /><span className="truncate" dir="auto" title={shopName}>{shopName}</span></div>
        <div className="mx-3 mb-3">
          <div className={cn('flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold', current === 'manager' ? 'bg-primary/25 text-white' : 'bg-warning/25 text-amber-200')} role="status" aria-label={`الوضع الحالي: ${modeLabel}`}>
            {current === 'manager' ? <ShieldCheck size={16} /> : <UserRound size={16} />}{modeLabel}
          </div>
        </div>
        <nav className="flex flex-col gap-1 px-3">
          {nav.map(({ to, label, icon: Icon, feature }, idx) => (
            <AppLink key={to} to={to} aria-current={(to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`)) ? 'page' : undefined}
              className={cn('flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold transition-colors', (to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`)) ? 'bg-primary' : 'hover:bg-sidebar-hover')}>
              <Icon size={18} />{label}
              {feature && license.data && !gateOpen(license.data.features, feature) && (
                <Lock size={12} className="shrink-0 opacity-70" aria-label="غير مشمولة في الترخيص" />
              )}
              {idx < 9 && <span className="ms-auto text-[10px] font-bold opacity-40" dir="ltr" title={`Ctrl+${idx + 1}`} aria-hidden="true">{idx + 1}</span>}
            </AppLink>
          ))}
        </nav>
        <UpdateNotice />
        <SmartAlertsPanel onOpen={() => setAlertsOpen(true)} />
        {pinEnabled && (
          <div className="mt-auto flex flex-col px-3 pb-4">
            <button type="button" onClick={requestLock} className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold text-white/80 transition-colors hover:bg-sidebar-hover hover:text-white">
              {current === 'technician' ? <><LogIn size={18} />تبديل المستخدم</> : <><Lock size={18} />قفل البرنامج</>}
            </button>
          </div>
        )}
      </aside>
      <main className="relative min-w-0 flex-1 overflow-y-auto p-6">{alert && current === 'manager' && <SecurityAlert alert={alert} onClose={() => setAlert(null)} />}<LicenseBanner /><ConflictBanner /><Outlet /></main>
      {alertsOpen && <div role="dialog" aria-modal="true" aria-label="التنبيهات" className="fixed inset-0 z-[80] overflow-y-auto bg-[#101418] text-[#f4f6f8]"><SmartAlertsPanel full onNavigate={() => setAlertsOpen(false)} onClose={() => setAlertsOpen(false)} /></div>}
      <GlobalHotkeys paths={nav.map((n) => n.to)} canLock={pinEnabled} onLock={requestLock} onHelp={() => setHelpOpen(true)} />
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <ShiftSummaryDialog open={summaryOpen} onLock={() => void doLock()} onCancel={() => setSummaryOpen(false)} />
      <FundShortfallHost />
    </div>
    </QuickActionsProvider>
    </RoleContext.Provider>
  );
}
