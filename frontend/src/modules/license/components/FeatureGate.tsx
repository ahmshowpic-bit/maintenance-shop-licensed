import type { LicenseGateName } from '@shared/types/license';
import type { ReactNode } from 'react';
import { useFeature } from '../hooks/useLicense';
import { FEATURE_LABEL, LockedFeature } from './FeatureLocked';

/**
 * Route-level entitlement gate: a locked section shows its surface blurred under the small
 * «رقّي الاشتراك» banner and its page never mounts, so no gated query fires. Other sections
 * are unaffected. While the license loads, the page renders normally (the backend still refuses).
 */
export function FeatureGate({ feature, children }: { feature: LicenseGateName; children: ReactNode }) {
  const allowed = useFeature(feature);
  if (allowed !== false) return <>{children}</>;
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-extrabold">{FEATURE_LABEL[feature]}</h1>
      <LockedFeature feature={feature}>
        <div className="space-y-4" aria-hidden="true">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="rounded-xl border border-border bg-card px-4 py-3">
                <div className="h-3 w-1/2 rounded bg-background" />
                <div className="mt-2 h-6 w-2/3 rounded bg-background" />
              </div>
            ))}
          </div>
          <div className="space-y-3 rounded-xl border border-border bg-card p-4">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="h-4 rounded bg-background" style={{ width: `${92 - i * 11}%` }} />
            ))}
          </div>
        </div>
      </LockedFeature>
    </div>
  );
}
