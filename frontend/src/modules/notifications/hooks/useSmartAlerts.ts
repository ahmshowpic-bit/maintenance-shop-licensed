import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { customersApi } from '@/api/customers';
import { repairsApi } from '@/api/repairs';
import { custKeys } from '@/modules/customers/hooks/useCustomers';
import { repairKeys } from '@/modules/devices/hooks/useRepairs';
import { buildAlerts, type SmartAlert } from '../lib/alerts';
import { playChime, saveSoundEnabled, soundEnabled } from '../lib/alertSound';

const REFRESH_MS = 60_000;             // data refresh
const PAGE = 100;                      // same query the Repairs board uses, so the cache is shared

const repairsQuery = (status: 'in_repair' | 'ready') => {
  const q = { status, page: 1, pageSize: PAGE } as const;
  return { queryKey: repairKeys.list(q), queryFn: () => repairsApi.list(q), refetchInterval: REFRESH_MS };
};

export function useSmartAlerts() {
  const inRepair = useQuery(repairsQuery('in_repair'));
  const ready = useQuery(repairsQuery('ready'));
  const debtors = useQuery({ queryKey: custKeys.summary, queryFn: customersApi.summary, refetchInterval: REFRESH_MS });
  const loaded = !!inRepair.data && !!ready.data && !!debtors.data;

  const alerts: SmartAlert[] = useMemo(() => {
    if (!inRepair.data || !ready.data || !debtors.data) return [];
    return buildAlerts({
      inRepair: inRepair.data.rows, ready: ready.data.rows, readyAllLoaded: ready.data.rows.length === ready.data.total,
      debtors: { count: debtors.data.owingCount, total: debtors.data.totalRemaining },
    });
  }, [inRepair.data, ready.data, debtors.data]);

  const [sound, setSound] = useState(soundEnabled);
  const toggleSound = () => {
    const next = !sound;
    setSound(next);
    saveSoundEnabled(next);
    if (next) playChime('success');      // instant feedback (and it unlocks audio on first click)
  };

  return { alerts, loaded, error: inRepair.isError || ready.isError || debtors.isError, sound, toggleSound };
}
