import { createContext, useContext, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { KEYS } from '@/lib/hotkeys';
import { useHotkey } from '@/lib/useHotkey';
import { NewRepairDialog } from '@/modules/devices/components/NewRepairDialog';
import { CustomerFormDialog } from '@/modules/customers/components/CustomerFormDialog';
import { ItemFormDialog } from '@/modules/inventory/components/ItemFormDialog';
import { QuickRepairDialog } from '@/modules/devices/components/QuickRepairDialog';
import { FindDeviceDialog } from '@/modules/devices/components/FindDeviceDialog';
import { DeviceReceivedDialog } from '@/modules/devices/components/DeviceReceivedDialog';

interface QuickActions { openQuick: () => void; openNew: () => void; openNewItem: () => void; openNewCustomer: () => void; openFind: () => void }
const Ctx = createContext<QuickActions>({ openQuick: () => undefined, openNew: () => undefined, openNewItem: () => undefined, openNewCustomer: () => undefined, openFind: () => undefined });
/** Open «طياري» / «عملية صيانة جديدة» / «صنف جديد» / «عميل جديد» / «فتح جهاز برقمه» from anywhere (the buttons on their own pages use this too). */
export const useQuickActions = (): QuickActions => useContext(Ctx);

/**
 * Owns the intake dialogs for the whole app, so F2 (طياري), F3 (عملية صيانة جديدة), F4 (صنف جديد), F5 (عميل جديد) and F6 (فتح جهاز برقمه) work on every page.
 * (F5 is the browser's reload key; the desktop app has no menu and the key is swallowed here, so nothing reloads by accident.)
 * A new repair taken from another page opens its details on the repairs page, exactly as it does there.
 */
export function QuickActionsProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [quickOpen, setQuickOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [itemOpen, setItemOpen] = useState(false);
  const [customerOpen, setCustomerOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  /** A device was just received: show its number first, then go on to its details. */
  const [received, setReceived] = useState<{ id: number; code: string } | null>(null);
  const openQuick = () => setQuickOpen(true);
  const openNew = () => setNewOpen(true);
  const openNewItem = () => setItemOpen(true);
  const openNewCustomer = () => setCustomerOpen(true);
  const openFind = () => setFindOpen(true);
  useHotkey(KEYS.quick, openQuick);
  useHotkey(KEYS.newRepair, openNew);
  useHotkey(KEYS.newItem, openNewItem);
  useHotkey(KEYS.newCustomer, openNewCustomer);
  useHotkey(KEYS.findDevice, openFind);
  return (
    <Ctx.Provider value={{ openQuick, openNew, openNewItem, openNewCustomer, openFind }}>
      {children}
      <QuickRepairDialog open={quickOpen} onOpenChange={setQuickOpen} />
      <CustomerFormDialog open={customerOpen} onOpenChange={setCustomerOpen} customer={null} />
      <ItemFormDialog open={itemOpen} onOpenChange={setItemOpen} item={null} />
      <FindDeviceDialog open={findOpen} onOpenChange={setFindOpen} onOpenDetails={(id) => { setFindOpen(false); navigate(`/repairs?open=${id}`); }} />
      <NewRepairDialog open={newOpen} onOpenChange={setNewOpen} onCreated={(id, code) => setReceived({ id, code })} />
      <DeviceReceivedDialog deviceCode={received?.code ?? null} onClose={() => { if (received) navigate(`/repairs?open=${received.id}`); setReceived(null); }} />
    </Ctx.Provider>
  );
}
