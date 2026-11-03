import { BarChart3, Boxes, Coins, Home, Keyboard, Lock, LogIn, ShieldCheck, UserRound, Wallet, Settings, Truck, Users, Wrench, type LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { AppLink } from '@/components/AppLink';
import { Kbd } from '@/components/Kbd';
import { installRewardSounds } from '@/modules/feedback/lib/installRewardSounds';
import { cn } from '@/lib/cn';
import { isBlockedFor, ROLE_LABEL, RoleContext, TECHNICIAN_BLOCKED, type Role } from '@/modules/auth/role';
import { SmartAlertsPanel } from '@/modules/notifications/components/SmartAlertsPanel';
import { LicenseBanner } from '@/modules/license/components/LicenseBanner';
import { UpdateNotice } from '@/modules/updates/components/UpdateNotice';
import { LockScreen } from '@/modules/settings/components/LockScreen';
import { useSettings } from '@/modules/settings/hooks/useSettings';
import { DEFAULT_SHOP_NAME } from '@/modules/settings/lib/pinForm';
import { FundShortfallHost } from '@/modules/treasury/components/FundShortfallHost';
import { GlobalHotkeys } from './GlobalHotkeys';
import { QuickActionsProvider } from './QuickActions';
import { ShortcutsDialog } from './ShortcutsDialog';

const NAV: Array<{ to: string; label: string; icon: LucideIcon; ready: boolean }> = [
  { to: '/', label: 'الرئيسية', icon: Home, ready: true },
  { to: '/inventory', label: 'المخزون', icon: Boxes, ready: true },
  { to: '/repairs', label: 'الصيانة', icon: Wrench, ready: true },
  { to: '/customers', label: 'العملاء', icon: Users, ready: true },
  { to: '/suppliers', label: 'الموردين', icon: Truck, ready: true },
  { to: '/capital', label: 'الدرج', icon: Wallet, ready: true },
  { to: '/profits', label: 'الأرباح', icon: Coins, ready: true },
  { to: '/reports', label: 'التقارير', icon: BarChart3, ready: true },
  { to: '/settings', label: 'الإعدادات', icon: Settings, ready: true },
];

/** Sidebar on the right (RTL), content on the left. Sections that are not built yet are visible but disabled. */
export function AppLayout() {
  const shop = useSettings();
  const shopName = shop.data?.shopName || DEFAULT_SHOP_NAME;
  const pinEnabled = shop.data?.pinEnabled ?? false;
  // role for this session: null = locked. 'manager' enters with the PIN, 'technician' enters without it (restricted).
  // While the lock is off everyone is a manager, so turning it on in Settings does not lock you out mid-work.
  const [role, setRole] = useState<Role | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => { if (shop.data && !shop.data.pinEnabled) setRole((r) => r ?? 'manager'); }, [shop.data]);
  useEffect(() => installRewardSounds(), []);
  useEffect(() => { document.title = shopName; }, [shopName]);        // Electron shows the page title in the window's title bar

  if (!shop.data && !shop.isError) return <div className="h-full bg-sidebar" />;     // nothing is shown until we know whether the lock is on
  if (pinEnabled && role === null) return <LockScreen shopName={shopName} onUnlock={() => setRole('manager')} onGuest={() => setRole('technician')} />;
  const current: Role = role ?? 'manager';
  if (isBlockedFor(current, pathname)) return <Navigate to="/" replace />;
  const nav = current === 'technician' ? NAV.filter((n) => !TECHNICIAN_BLOCKED.some((p) => p === n.to)) : NAV;

  return (
    <RoleContext.Provider value={current}>
    <QuickActionsProvider>
    <div className="flex h-full">
      <aside className="flex w-56 shrink-0 flex-col overflow-hidden bg-sidebar text-white" aria-label="التنقل الرئيسي">
        <div className="flex items-center gap-2.5 px-4 py-5 text-base font-extrabold whitespace-nowrap"><Wrench size={20} className="shrink-0" /><span className="truncate" dir="auto" title={shopName}>{shopName}</span></div>
        <div className="mx-3 mb-3">
          <div className={cn('flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold', current === 'manager' ? 'bg-primary/25 text-white' : 'bg-warning/25 text-amber-200')} role="status" aria-label={`الوضع الحالي: ${ROLE_LABEL[current]}`}>
            {current === 'manager' ? <ShieldCheck size={16} /> : <UserRound size={16} />}{ROLE_LABEL[current]}
          </div>
        </div>
        <nav className="flex flex-col gap-1 px-3">
          {nav.map(({ to, label, icon: Icon, ready }, idx) =>
            ready ? (
              <AppLink key={to} to={to} aria-current={(to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`)) ? 'page' : undefined}
                className={cn('flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold transition-colors', (to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`)) ? 'bg-primary' : 'hover:bg-sidebar-hover')}>
                <Icon size={18} />{label}
                {idx < 9 && <span className="ms-auto text-[10px] font-bold opacity-40" dir="ltr" title={`Ctrl+${idx + 1}`} aria-hidden="true">{idx + 1}</span>}
              </AppLink>
            ) : (
              <span key={to} aria-disabled="true" className="flex cursor-not-allowed items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold opacity-45">
                <Icon size={18} />{label}<span className="ms-auto text-[10px] font-bold">قريباً</span>
              </span>
            ),
          )}
        </nav>
        <UpdateNotice />
        <SmartAlertsPanel />
        <div className="flex flex-col px-3 pb-1">
          <button type="button" onClick={() => setHelpOpen(true)} title="اختصارات الكيبورد (F1)" className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-semibold text-white/80 transition-colors hover:bg-sidebar-hover hover:text-white">
            <Keyboard size={18} />الاختصارات<Kbd className="ms-auto">F1</Kbd>
          </button>
        </div>
        {pinEnabled && (
          <div className="flex flex-col px-3 pb-4">
            <button type="button" onClick={() => setRole(null)} className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold text-white/80 transition-colors hover:bg-sidebar-hover hover:text-white">
              {current === 'technician' ? <><LogIn size={18} />دخول المدير</> : <><Lock size={18} />قفل البرنامج</>}
            </button>
          </div>
        )}
      </aside>
      <main className="relative min-w-0 flex-1 overflow-y-auto p-6"><LicenseBanner /><Outlet /></main>
      <GlobalHotkeys paths={nav.map((n) => n.to)} canLock={pinEnabled} onLock={() => setRole(null)} onHelp={() => setHelpOpen(true)} />
      <ShortcutsDialog open={helpOpen} onOpenChange={setHelpOpen} />
      <FundShortfallHost />
    </div>
    </QuickActionsProvider>
    </RoleContext.Provider>
  );
}
