import { createContext, useContext, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { KEYS } from '@/lib/hotkeys';
import { useHotkey } from '@/lib/useHotkey';
import { NewRepairDialog } from '@/modules/devices/components/NewRepairDialog';
import { QuickRepairDialog } from '@/modules/devices/components/QuickRepairDialog';

interface QuickActions { openQuick: () => void; openNew: () => void }
const Ctx = createContext<QuickActions>({ openQuick: () => undefined, openNew: () => undefined });
/** Open «طياري» / «عملية صيانة جديدة» from anywhere (the buttons on the repairs page use this too). */
export const useQuickActions = (): QuickActions => useContext(Ctx);

/**
 * Owns the two intake dialogs for the whole app, so F2 (طياري) and F3 (عملية صيانة جديدة) work on every page, not just الصيانة.
 * A new repair taken from another page opens its details on the repairs page, exactly as it does there.
 */
export function QuickActionsProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [quickOpen, setQuickOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const openQuick = () => setQuickOpen(true);
  const openNew = () => setNewOpen(true);
  useHotkey(KEYS.quick, openQuick);
  useHotkey(KEYS.newRepair, openNew);
  return (
    <Ctx.Provider value={{ openQuick, openNew }}>
      {children}
      <QuickRepairDialog open={quickOpen} onOpenChange={setQuickOpen} />
      <NewRepairDialog open={newOpen} onOpenChange={setNewOpen} onCreated={(id) => navigate(`/repairs?open=${id}`)} />
    </Ctx.Provider>
  );
}
