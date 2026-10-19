import { Globe } from 'lucide-react';
import { toast } from 'sonner';
import { openWebsite } from '@/lib/website';

/** «موقعنا»: opens the owner's site (updates, other programs) in the browser. The address itself is never shown. */
export function WebsiteButton() {
  return (
    <button
      type="button"
      title="تحديثات وبرامج أخرى"
      aria-label="موقعنا — تحديثات وبرامج أخرى"
      onClick={() => { openWebsite().catch(() => toast.error('تعذّر فتح الموقع')); }}
      style={{ backgroundImage: 'linear-gradient(90deg, var(--color-primary), var(--color-info))' }}
      className="inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-bold text-white shadow-sm transition hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    >
      <Globe size={14} aria-hidden="true" />موقعنا
    </button>
  );
}
