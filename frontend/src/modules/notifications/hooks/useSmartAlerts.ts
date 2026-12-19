import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { customersApi } from '@/api/customers';
import { inventoryApi } from '@/api/inventory';
import { repairsApi } from '@/api/repairs';
import { suppliersApi } from '@/api/suppliers';
import { custKeys } from '@/modules/customers/hooks/useCustomers';
import { repairKeys } from '@/modules/devices/hooks/useRepairs';
import { invKeys } from '@/modules/inventory/hooks/useInventory';
import { supKeys } from '@/modules/suppliers/hooks/useSuppliers';
import { buildAlerts, gotWorse, TONE_RANK, type SmartAlert } from '../lib/alerts';
import { playChime, saveSoundEnabled, soundEnabled } from '../lib/alertSound';
import { reportAttention } from '../lib/attention';
import { useFeature } from '@/modules/license/hooks/useLicense';

const REFRESH_MS = 60_000;             // data refresh
const DEBTORS_REFRESH_MS = 5 * 60_000;   // the debtors total scans every repair: refreshed on every write (invalidateQueries) and every 5 min, not every minute
const PAGE = 100;                      // same query the Repairs board uses, so the cache is shared

const repairsQuery = (status: 'in_repair' | 'ready') => {
  const q = { status, page: 1, pageSize: PAGE } as const;
  return { queryKey: repairKeys.list(q), queryFn: () => repairsApi.list(q), refetchInterval: REFRESH_MS };
};

// Module level so locking / unlocking the app (which re-mounts the sidebar) does not replay the sound for things already known.
let known: Map<string, { count: number; rank: number }> | null = null;

export function useSmartAlerts() {
  const maintenance = useFeature('maintenance');
  const customers = useFeature('customers');
  const inventory = useFeature('inventory');
  const suppliersAllowed = useFeature('suppliers');
  const inRepair = useQuery({ ...repairsQuery('in_repair'), enabled: maintenance === true });
  const ready = useQuery({ ...repairsQuery('ready'), enabled: maintenance === true });
  const debtors = useQuery({ queryKey: custKeys.summary, queryFn: customersApi.summary, refetchInterval: DEBTORS_REFRESH_MS, enabled: customers === true });
  // stock and suppliers are extras: if they fail, are slow, or are not in the license, the other cards still show
  const stats = useQuery({ queryKey: invKeys.stats, queryFn: inventoryApi.stats, refetchInterval: REFRESH_MS, retry: false, enabled: inventory === true });
  const suppliers = useQuery({ queryKey: supKeys.summary, queryFn: suppliersApi.summary, refetchInterval: REFRESH_MS, retry: false, enabled: suppliersAllowed === true });
  const loaded = (maintenance !== true || (!!inRepair.data && !!ready.data)) && (customers !== true || !!debtors.data);

  const alerts: SmartAlert[] = useMemo(() => {
    if (!loaded) return [];
    return buildAlerts({
      inRepair: inRepair.data?.rows ?? [], ready: ready.data?.rows ?? [],
      readyAllLoaded: !ready.data || ready.data.rows.length === ready.data.total,
      debtors: { count: debtors.data?.owingCount ?? 0, total: debtors.data?.totalRemaining ?? 0 },
      ...(stats.data ? { stock: { out: stats.data.outOfStock, low: stats.data.lowStock } } : {}),
      ...(suppliers.data ? { suppliers: { count: suppliers.data.owingCount, total: suppliers.data.outstanding } } : {}),
    });
  }, [loaded, inRepair.data, ready.data, debtors.data, stats.data, suppliers.data]);

  const lastReported = useRef<number | null>(null);
  const [sound, setSound] = useState(soundEnabled);
  const soundRef = useRef(sound); soundRef.current = sound;
  const toggleSound = () => {
    const next = !sound;
    setSound(next);
    saveSoundEnabled(next);
    if (next) playChime('success');      // instant feedback (and it unlocks audio on first click)
  };

  // The cards stay on screen all the time, so the sound is only for CHANGE: a new card, a bigger count or a redder tone.
  // The first load plays once, and only if something actually needs attention.
  useEffect(() => {
    if (!loaded) return;
    const first = known === null;
    const worse = gotWorse(known ?? new Map(), alerts);
    known = new Map(alerts.map((a) => [a.id, { count: a.count, rank: TONE_RANK[a.tone] }]));
    if (worse && soundRef.current && (!first || worse.tone !== 'success')) playChime(worse.tone);
    // taskbar badge always follows the number of cards that need attention; a Windows notification only for something NEW (never for what was already there when the app opened)
    const needAttention = alerts.filter((a) => a.tone !== 'success').length;
    const notice = worse && !first && worse.tone !== 'success' ? { title: 'تنبيه جديد', body: `${worse.title} — ${worse.detail}`, silent: !soundRef.current } : null;
    // The minute refresh rebuilds the same list: only report when the badge count changes
    // or there is a genuinely new notice, instead of redrawing the badge every minute.
    if (notice || needAttention !== lastReported.current) {
      lastReported.current = needAttention;
      reportAttention(needAttention, notice);
    }
  }, [alerts, loaded]);

  const retry = (): void => { void inRepair.refetch(); void ready.refetch(); void debtors.refetch(); void stats.refetch(); void suppliers.refetch(); };
  return { alerts, loaded, error: inRepair.isError || ready.isError || debtors.isError, retry, sound, toggleSound };
}
