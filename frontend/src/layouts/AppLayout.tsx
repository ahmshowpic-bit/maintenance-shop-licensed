import { BarChart3, Boxes, Coins, Home, PiggyBank, Settings, Truck, Users, Wrench, type LucideIcon } from 'lucide-react';
import { NavLink, Outlet } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { LicenseBanner } from '@/modules/license/components/LicenseBanner';
import { useSettings } from '@/modules/settings/hooks/useSettings';

const NAV: Array<{ to: string; label: string; icon: LucideIcon; ready: boolean }> = [
  { to: '/', label: 'الرئيسية', icon: Home, ready: true },
  { to: '/inventory', label: 'المخزون', icon: Boxes, ready: true },
  { to: '/repairs', label: 'الصيانة', icon: Wrench, ready: true },
  { to: '/customers', label: 'العملاء', icon: Users, ready: true },
  { to: '/suppliers', label: 'الموردين', icon: Truck, ready: true },
  { to: '/capital', label: 'رأس المال', icon: PiggyBank, ready: true },
  { to: '/profits', label: 'الأرباح', icon: Coins, ready: true },
  { to: '/reports', label: 'التقارير', icon: BarChart3, ready: true },
  { to: '/settings', label: 'الإعدادات', icon: Settings, ready: true },
];

/** Sidebar on the right (RTL), content on the left. Sections that are not built yet are visible but disabled. */
export function AppLayout() {
  const shop = useSettings();
  return (
    <div className="flex h-full">
      <aside className="flex w-56 shrink-0 flex-col bg-sidebar text-white" aria-label="التنقل الرئيسي">
        <div className="flex items-center gap-2.5 px-4 py-5 text-base font-extrabold whitespace-nowrap"><Wrench size={20} className="shrink-0" /><span className="truncate" title={shop.data?.shopName}>{shop.data?.shopName ?? 'مدير صيانة المتخصص'}</span></div>
        <nav className="flex flex-col gap-1 px-3">
          {NAV.map(({ to, label, icon: Icon, ready }) =>
            ready ? (
              <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => cn('flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold transition-colors', isActive ? 'bg-primary' : 'hover:bg-sidebar-hover')}>
                <Icon size={18} />{label}
              </NavLink>
            ) : (
              <span key={to} aria-disabled="true" className="flex cursor-not-allowed items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-semibold opacity-45">
                <Icon size={18} />{label}<span className="ms-auto text-[10px] font-bold">قريباً</span>
              </span>
            ),
          )}
        </nav>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto p-6"><LicenseBanner /><Outlet /></main>
    </div>
  );
}
