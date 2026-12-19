import type { RequestHandler } from 'express';
import { GATE_ENTITLEMENT, type LicenseGateName } from '../../../../shared/types/license';
import { AppError } from '../errors';
import { assertLicenseKeyIntegrity } from '../license/license';
import type { LicenseService } from '../license/licenseService';
import { LICENSE_PUBLIC_KEY } from '../license/publicKey';

const READ = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Still allowed when the license is expired: creating/verifying a backup, so the owner can always save the data. */
const BACKUP_OK = /^\/settings\/(backups(\/[^/]+\/verify)?|cloud-backup\/(run|connect))$/;
/** Also allowed: unlocking the app lock (PIN / recovery key). Otherwise an expired license plus a PIN would lock the owner out of his own data. */
const UNLOCK_OK = /^\/settings\/pin\/(verify|recover)$/;

/** Labels by internal gate (the surface being locked), not by entitlement name. */
export const FEATURE_LABELS: Record<LicenseGateName, string> = {
  maintenance: 'الصيانة', inventory: 'المخزون', customers: 'العملاء', suppliers: 'الموردين',
  treasury: 'الدرج', profits: 'الأرباح', reports: 'التقارير', shortages: 'نواقص المخزون',
  sync: 'المزامنة مع الهاتف', staff: 'الفنيين',
  backup: 'النسخ الاحتياطي', whatsapp: 'واتساب', export: 'التصدير',
};

/**
 * Gate-locked route families, most specific first. Gates are internal surfaces;
 * each opens with exactly one signed entitlement (GATE_ENTITLEMENT:
 * maintenance/staff <- repairs, profits <- reports, the rest same-named).
 * A route may accept ANY of several gates where one workflow legitimately
 * needs another's picker data (maintenance needs the customer list and the
 * part search; a supplier invoice needs the part search; the profits page
 * needs one figure from the report summary). Locking one entitlement
 * therefore never breaks another workflow that shares its data.
 * Home/dashboard, settings, PIN unlock and the Google account link itself
 * (shared by sync and backup; disconnect must always work) are never gated.
 * Backup routes ARE gated by the backup entitlement — except in the
 * clock/quarantine view-only state below, where saving the shop's data is a
 * rescue path and stays possible whatever the license includes.
 * whatsapp/export have no backend route: they are enforced at the Electron
 * IPC handlers (and hidden/disabled in the UI).
 */
const FEATURE_ROUTES: { gates: LicenseGateName[]; methods?: string[]; test: RegExp }[] = [
  { gates: ['sync'], test: /^\/sync(\/|$)/ },
  { gates: ['reports', 'profits'], test: /^\/reports\/summary$/ },
  { gates: ['reports', 'treasury'], test: /^\/reports\/capital-facts$/ },
  { gates: ['reports'], test: /^\/reports(\/|$)/ },
  { gates: ['shortages'], test: /^\/inventory\/alerts$/ },
  { gates: ['inventory', 'maintenance', 'suppliers'], methods: ['GET'], test: /^\/inventory\/(items\/search|categories)$/ },
  { gates: ['inventory', 'suppliers'], methods: ['GET'], test: /^\/inventory\/items\/\d+$/ },
  { gates: ['inventory'], test: /^\/inventory(\/|$)/ },
  { gates: ['customers'], test: /^\/customers\/summary$/ },
  { gates: ['customers', 'maintenance'], methods: ['GET'], test: /^\/customers$/ },
  { gates: ['customers', 'maintenance'], methods: ['PATCH'], test: /^\/customers\/\d+$/ },
  { gates: ['customers'], test: /^\/customers(\/|$)/ },
  { gates: ['suppliers'], test: /^\/suppliers(\/|$)/ },
  { gates: ['treasury'], test: /^\/treasury\/(capital(\/|$)|shop-capital$)/ },
  { gates: ['profits'], test: /^\/treasury\/profits(\/|$)/ },
  { gates: ['treasury', 'profits'], test: /^\/treasury(\/|$)/ },
  { gates: ['maintenance'], test: /^\/repairs(\/|$)/ },
  { gates: ['staff'], test: /^\/settings\/staff(\/|$)/ },
  { gates: ['backup'], test: /^\/settings\/backups(\/|$)/ },
  // Cloud backup actions only: status/connect/link/password/disconnect stay
  // open (the one Google link also signs sync in, and unlinking must work).
  { gates: ['backup'], test: /^\/settings\/cloud-backup\/(run|backups|(windows|android)\/[^/]+\/restore)$/ },
];
export const featureLockedMessage = (label: string): string =>
  `ميزة ${label} غير مشمولة في ترخيصك الحالي. رقِّ اشتراكك لتفعيلها بالتواصل مع الدعم.`;

/**
 * Runs after the session-token guard. Active license: everything passes. Expired license (or a clock set back,
 * or a quarantined license after tamper evidence): read-only mode. No usable license at all: everything
 * except /license is refused. An entitlement the signed license does not include is refused in every state
 * (legacy licenses include all 11), except the clock/quarantine rescue paths noted above.
 */
export function licenseGuard(
  service: Pick<LicenseService, 'status'> & Partial<Pick<LicenseService, 'recheckIfChanged' | 'hasFeature' | 'hasGate'>>,
): RequestHandler {
  assertLicenseKeyIntegrity(LICENSE_PUBLIC_KEY);   // second copy of the check (licenseService holds the first)
  const gateOpen = (gate: LicenseGateName): boolean =>
    service.hasGate ? service.hasGate(gate) : service.hasFeature!(GATE_ENTITLEMENT[gate]);
  return (req, _res, next) => {
    if (req.path === '/license' || req.path.startsWith('/license/')) return next();
    // Distributed integrity check on the guard path: if the license/marker files changed since the service
    // last judged them (tampering while the app runs), re-evaluate the markers now — tamper evidence
    // quarantines the license and wipes reachable session keys before this request is judged.
    service.recheckIfChanged?.();
    const s = service.status();
    if (s.state !== 'active' && s.state !== 'expired' && s.state !== 'clock') {
      return next(new AppError('LICENSE_REQUIRED', s.message, 403));
    }
    // View-only clock/quarantine state reads everything: the shop's own data stays visible while the
    // license is sorted out. Feature locks bite on an active license, and on an expired one (renewal).
    const gated = s.state === 'clock' ? undefined
      : FEATURE_ROUTES.find((r) => r.test.test(req.path) && (!r.methods || r.methods.includes(req.method)));
    if (gated && (service.hasGate || service.hasFeature) && !gated.gates.some(gateOpen)) {
      return next(new AppError('FEATURE_LOCKED', featureLockedMessage(FEATURE_LABELS[gated.gates[0]!]), 403));
    }
    if (s.state === 'active') return next();
    if (READ.has(req.method) || (req.method === 'POST' && (BACKUP_OK.test(req.path) || UNLOCK_OK.test(req.path)))) return next();
    return next(new AppError('LICENSE_EXPIRED', s.message, 403));
  };
}
