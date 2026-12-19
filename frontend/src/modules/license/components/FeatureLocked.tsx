import { Lock, Sparkles } from 'lucide-react';
import type { ReactNode } from 'react';

/** Labels by internal gate (the locked surface). */
export const FEATURE_LABEL = {
  maintenance: 'الصيانة',
  inventory: 'المخزون',
  customers: 'العملاء',
  suppliers: 'الموردين',
  treasury: 'الدرج',
  profits: 'الأرباح',
  reports: 'التقارير',
  shortages: 'نواقص المخزون',
  sync: 'المزامنة مع الهاتف',
  staff: 'الفنيين',
  backup: 'النسخ الاحتياطي',
  whatsapp: 'واتساب',
  export: 'التصدير',
} as const;

/** Labels by signed entitlement (the 11 tool names), for the license card's included-features list. */
export const ENTITLEMENT_LABEL = {
  sync: 'المزامنة مع الهاتف',
  reports: 'التقارير',
  shortages: 'نواقص المخزون',
  inventory: 'المخزون',
  customers: 'العملاء',
  suppliers: 'الموردين',
  repairs: 'الصيانة',
  treasury: 'الدرج',
  backup: 'النسخ الاحتياطي',
  whatsapp: 'واتساب',
  export: 'التصدير',
} as const;

/**
 * Small locked-feature banner: formal sales Arabic, no prices. The backend refuses the feature
 * regardless of this UI; the banner only explains the lock and invites the upgrade.
 */
export function FeatureLocked({ feature }: { feature: keyof typeof FEATURE_LABEL }) {
  return (
    <div
      role="note"
      className="mx-auto flex w-fit max-w-full items-center gap-3 rounded-2xl border border-primary/25 bg-card/95 px-4 py-3 shadow-lg backdrop-blur"
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary">
        <Lock size={17} aria-hidden="true" />
      </span>
      <span className="min-w-0 text-start">
        <span className="flex items-center gap-1.5 text-sm font-extrabold">
          رقّي الاشتراك
          <Sparkles size={14} className="text-primary" aria-hidden="true" />
        </span>
        <span className="block text-xs leading-relaxed text-muted">
          ميزة {FEATURE_LABEL[feature]} غير مشمولة في ترخيصك الحالي. رقِّ اشتراكك لتفعيلها والاستفادة منها كاملة،
          وذلك بالتواصل مع الدعم وإرسال كود الجهاز من بطاقة الترخيص في الإعدادات.
        </span>
      </span>
    </div>
  );
}

/**
 * The feature stays visible but locked: its surface is shown blurred and inert under the small
 * upgrade banner, so the owner sees what he would get without the feature ever running.
 */
export function LockedFeature({ feature, children }: { feature: keyof typeof FEATURE_LABEL; children: ReactNode }) {
  return (
    <div className="relative overflow-hidden rounded-xl">
      <div aria-hidden="true" className="pointer-events-none select-none opacity-60 blur-[2px]">
        {children}
      </div>
      <div className="absolute inset-0 flex items-center justify-center p-4">
        <FeatureLocked feature={feature} />
      </div>
    </div>
  );
}
