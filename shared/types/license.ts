export type LicenseStateName = 'none' | 'invalid' | 'mismatch' | 'active' | 'expired' | 'clock';
export type LicensePlanName = 'lifetime' | 'term';
/**
 * Entitlement names exactly as the license tool signs them in payload `f`
 * (canonical order). Nothing else may appear in a signed feature list:
 * the old internal names (maintenance/profits/staff) are gates, not
 * entitlements — see LicenseGateName below.
 */
export type LicenseFeatureName =
  | 'sync' | 'reports' | 'shortages' | 'inventory' | 'customers'
  | 'suppliers' | 'repairs' | 'treasury' | 'backup' | 'whatsapp' | 'export';

/**
 * Internal gates: the surfaces this program locks. Every gate is opened by
 * exactly one signed entitlement. Decided mapping (documented, do not drift):
 *  - maintenance (repairs section)  <- repairs
 *  - staff (technicians + activity) <- repairs (staff is included when
 *    repairs is open; there is no separate staff entitlement to sell)
 *  - profits (profits page/drawer)  <- reports (profits is part of reports)
 *  - every other gate keeps its entitlement's name.
 */
export type LicenseGateName =
  | 'maintenance' | 'inventory' | 'customers' | 'suppliers' | 'treasury'
  | 'profits' | 'reports' | 'shortages' | 'sync' | 'staff'
  | 'backup' | 'whatsapp' | 'export';

export const GATE_ENTITLEMENT: Record<LicenseGateName, LicenseFeatureName> = {
  maintenance: 'repairs',
  staff: 'repairs',
  profits: 'reports',
  inventory: 'inventory',
  customers: 'customers',
  suppliers: 'suppliers',
  treasury: 'treasury',
  reports: 'reports',
  shortages: 'shortages',
  sync: 'sync',
  backup: 'backup',
  whatsapp: 'whatsapp',
  export: 'export',
};

/** Is this internal gate open under an effective entitlement list? */
export const gateOpen = (features: readonly LicenseFeatureName[], gate: LicenseGateName): boolean =>
  features.includes(GATE_ENTITLEMENT[gate]);

/** What the UI shows. `message` is Arabic and ready to display. */
export interface LicenseStatus {
  state: LicenseStateName;
  message: string;
  deviceId: string;
  /** Hash of this PC's hardware identifiers (lifetime binding), null when no genuine serials could be read. */
  hardwareId: string | null;
  /** Plan of the stored license; null when there is no usable stored license. */
  plan: LicensePlanName | null;
  /** Effective entitlements (tool names) the stored license includes; legacy licenses include all 11. Empty when none is usable. */
  features: LicenseFeatureName[];
  owner: string | null;
  /** last day label from the license, YYYY-MM-DD (the license stops working at the start of this day); null for lifetime */
  expiresAt: string | null;
  daysLeft: number | null;
  /** how many licenses were issued to this device so far (1 = first activation) */
  activations: number | null;
}
export interface ActivateBody { code: string }
