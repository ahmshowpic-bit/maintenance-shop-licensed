import { createContext, useContext, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { KEYS } from '@/lib/hotkeys';
import { useHotkey } from '@/lib/useHotkey';
import { NewRepairDialog } from '@/modules/devices/components/NewRepairDialog';
import { CustomerFormDialog } from '@/modules/customers/components/CustomerFormDialog';
import { ItemFormDialog } from '@/modules/inventory/components/ItemFormDialog';
import { QuickRepairDialog } from '@/modules/devices/components/QuickRepairDialog';

interface QuickActions { openQuick: () => void; openNew: () => void; openNewItem: () => void; openNewCustomer: () => void }
const Ctx = createContext<QuickActions>({ openQuick: () => undefined, openNew: () => undefined, openNewItem: () => undefined, openNewCustomer: () => undefined });
/** Open «طياري» / «عملية صيانة جديدة» / «صنف جديد» / «عميل جديد» from anywhere (the buttons on their own pages use this too). */
export const useQuickActions = (): QuickActions => useContext(Ctx);

/**
 * Owns the intake dialogs for the whole app, so F2 (طياري), F3 (عملية صيانة جديدة), F4 (صنف جديد) and F5 (عميل جديد) work on every page.
 * (F5 is the browser's reload key; the desktop app has no menu and the key is swallowed here, so nothing reloads by accident.)
 * A new repair taken from another page opens its details on the repairs page, exactly as it does there.
 */
export function QuickActionsProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [quickOpen, setQuickOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [itemOpen, setItemOpen] = useState(false);
  const [customerOpen, setCustomerOpen] = useState(false);
  const openQuick = () => setQuickOpen(true);
  const openNew = () => setNewOpen(true);
  const openNewItem = () => setItemOpen(true);
  const openNewCustomer = () => setCustomerOpen(true);
  useHotkey(KEYS.quick, openQuick);
  useHotkey(KEYS.newRepair, openNew);
  useHotkey(KEYS.newItem, openNewItem);
  useHotkey(KEYS.newCustomer, openNewCustomer);
  return (
    <Ctx.Provider value={{ openQuick, openNew, openNewItem, openNewCustomer }}>
      {children}
      <QuickRepairDialog open={quickOpen} onOpenChange={setQuickOpen} />
      <CustomerFormDialog open={customerOpen} onOpenChange={setCustomerOpen} customer={null} />
      <ItemFormDialog open={itemOpen} onOpenChange={setItemOpen} item={null} />
      <NewRepairDialog open={newOpen} onOpenChange={setNewOpen} onCreated={(id) => navigate(`/repairs?open=${id}`)} />
    </Ctx.Provider>
  );
}
