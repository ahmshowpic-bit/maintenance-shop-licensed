import { LicenseCard } from '@/modules/license/components/LicenseCard';
import { BackupCard } from '../components/BackupCard';
import { CloudBackupCard } from '../components/CloudBackupCard';
import { LockOptionsCard } from '../components/LockOptionsCard';
import { PinCard } from '../components/PinCard';
import { StaffCard } from '../components/StaffCard';
import { ShopInfoCard } from '../components/ShopInfoCard';
import { SyncCard } from '../components/SyncCard';
import { SyncDiagnosticsCard } from '../components/SyncDiagnosticsCard';
import { SignInCard } from '../components/SignInCard';
import { useSettings } from '../hooks/useSettings';
import { ErrorState } from '@/components/ErrorState';

/**
 * One screen, two columns, no scrolling at the normal window size:
 * right = license + app lock, left = shop details + backups. (On a very small window the page just scrolls.)
 */
export function SettingsPage() {
  const q = useSettings();
  const loading = q.isError
    ? <div className="rounded-xl border border-border bg-card"><ErrorState title="تعذّر تحميل الإعدادات." error={q.error} onRetry={() => void q.refetch()} retrying={q.isFetching} /></div>
    : <p className="rounded-xl border border-border bg-card p-6 text-center text-sm text-muted">جارٍ التحميل…</p>;
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-extrabold">الإعدادات</h1>
      <div className="grid items-start gap-4 md:grid-cols-2">
        <div className="min-w-0 space-y-4">
          <LicenseCard />
          {q.data ? <><PinCard settings={q.data} /><LockOptionsCard settings={q.data} /></> : null}
        </div>
        <div className="min-w-0 space-y-4">
          {q.data
            ? <><ShopInfoCard key={`${q.data.shopName}|${q.data.shopPhone}|${q.data.shopAddress}`} settings={q.data} /><BackupCard settings={q.data} /><CloudBackupCard /><SignInCard /><SyncCard /><SyncDiagnosticsCard /></>
            : loading}
        </div>
      </div>
      {q.data ? <StaffCard settings={q.data} /> : null}
    </div>
  );
}
