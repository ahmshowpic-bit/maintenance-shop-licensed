import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { customersApi } from '@/api/customers';
import { repairsApi } from '@/api/repairs';
import { custKeys } from '@/modules/customers/hooks/useCustomers';
import { repairKeys } from '@/modules/devices/hooks/useRepairs';
import { buildAlerts, combineAlerts, gotWorse, TONE_RANK, type SmartAlert } from '../lib/alerts';
import { playChime, saveSoundEnabled, soundEnabled, speakAlert } from '../lib/alertSound';

const REFRESH_MS = 60_000;             // data refresh
const REMINDER_MS = 30 * 60_000;       // repeat the sound for unresolved warnings
const PAGE = 100;                      // same query the Repairs board uses, so the cache is shared
let greeted = false;                   // greet once per app session, not on every unlock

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

  const prev = useRef<Map<string, { count: number; rank: number }> | null>(null);
  useEffect(() => {
    if (!loaded) return;
    const before = prev.current;
    prev.current = new Map(alerts.map((a) => [a.id, { count: a.count, rank: TONE_RANK[a.tone] }]));
    if (!sound) return;
    const worse = before ? gotWorse(before, alerts) : (greeted ? null : alerts[0] ?? null);   // first load: greet with the most urgent card
    greeted = true;
    if (!worse || (!before && worse.tone === 'success')) return;      // a calm first load stays quiet
    playChime(worse.tone);
    speakAlert(combineAlerts(alerts));                                // read ALL the alerts, most urgent first
  }, [alerts, loaded, sound]);

  // gentle reminder while something urgent is still unresolved
  const latest = useRef(alerts);
  latest.current = alerts;
  useEffect(() => {
    if (!sound) return undefined;
    const t = setInterval(() => {
      const top = latest.current.find((a) => a.tone !== 'success');
      if (top) { playChime(top.tone); speakAlert(combineAlerts(latest.current)); }
    }, REMINDER_MS);
    return () => clearInterval(t);
  }, [sound]);

  return { alerts, loaded, error: inRepair.isError || ready.isError || debtors.isError, sound, toggleSound };
}
