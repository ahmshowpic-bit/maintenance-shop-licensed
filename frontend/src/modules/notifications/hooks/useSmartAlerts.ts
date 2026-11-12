import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { customersApi } from '@/api/customers';
import { repairsApi } from '@/api/repairs';
import { custKeys } from '@/modules/customers/hooks/useCustomers';
import { repairKeys } from '@/modules/devices/hooks/useRepairs';
import { buildAlerts, gotWorse, TONE_RANK, type SmartAlert } from '../lib/alerts';
import { playChime, saveSoundEnabled, soundEnabled } from '../lib/alertSound';

const REFRESH_MS = 60_000;             // data refresh
const PAGE = 100;                      // same query the Repairs board uses, so the cache is shared

const repairsQuery = (status: 'in_repair' | 'ready') => {
  const q = { status, page: 1, pageSize: PAGE } as const;
  return { queryKey: repairKeys.list(q), queryFn: () => repairsApi.list(q), refetchInterval: REFRESH_MS };
};

// Module level so locking / unlocking the app (which re-mounts the sidebar) does not replay the sound for things already known.
let known: Map<string, { count: number; rank: number }> | null = null;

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
  }, [alerts, loaded]);

  return { alerts, loaded, error: inRepair.isError || ready.isError || debtors.isError, sound, toggleSound };
}
