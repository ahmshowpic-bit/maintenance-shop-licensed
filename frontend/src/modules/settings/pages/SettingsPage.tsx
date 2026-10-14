import { LicenseCard } from '@/modules/license/components/LicenseCard';
import { BackupCard } from '../components/BackupCard';
import { ShopInfoCard } from '../components/ShopInfoCard';
import { useSettings } from '../hooks/useSettings';

export function SettingsPage() {
  const q = useSettings();
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-extrabold">الإعدادات</h1>
      <LicenseCard />
      {q.isError ? <p role="alert" className="p-10 text-center text-danger">تعذّر تحميل الإعدادات: {q.error.message}</p>
        : !q.data ? <p className="p-10 text-center text-muted">جارٍ التحميل…</p>
        : (
          <>
            <ShopInfoCard key={`${q.data.shopName}|${q.data.shopPhone}|${q.data.shopAddress}`} settings={q.data} />
            <BackupCard settings={q.data} />
          </>
        )}
    </div>
  );
}
