import { AppLink as Link } from '@/components/AppLink';
import { cn } from '@/lib/cn';
import { useLicense } from '../hooks/useLicense';
import { licenseNotice } from '../lib/licenseNotice';

/** Top-of-page notice: 14 days before expiry (amber), and while expired / clock wrong (red, read-only mode). */
export function LicenseBanner() {
  const { data } = useLicense();
  const n = licenseNotice(data);
  if (!n) return null;
  return (
    <div role={n.level === 'danger' ? 'alert' : 'status'} className={cn('mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold', n.level === 'danger' ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning')}>
      <span>{n.text}</span>
      <Link to="/settings" className="underline">فتح الإعدادات</Link>
    </div>
  );
}
