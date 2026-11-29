import { createContext, useContext, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { CustomerBrief } from '@shared/types/repairs';
import { KEYS } from '@/lib/hotkeys';
import { useHotkey } from '@/lib/useHotkey';
import { NewRepairDialog } from '@/modules/devices/components/NewRepairDialog';
import { ReceiveWizard } from '@/modules/devices/components/ReceiveWizard';
import { getReceiveMode, setReceiveMode, type ReceiveMode } from '@/lib/receiveMode';
import { CustomerFormDialog } from '@/modules/customers/components/CustomerFormDialog';
import { ItemFormDialog } from '@/modules/inventory/components/ItemFormDialog';
import { NewItemWizard } from '@/modules/inventory/components/NewItemWizard';
import { getItemMode, setItemMode, type ItemMode } from '@/lib/itemMode';
import { QuickRepairDialog } from '@/modules/devices/components/QuickRepairDialog';
import { FindDeviceDialog } from '@/modules/devices/components/FindDeviceDialog';
import { DeviceReceivedDialog } from '@/modules/devices/components/DeviceReceivedDialog';

interface QuickActions { openQuick: () => void; openNew: () => void; openNewFor: (customer: CustomerBrief) => void; openNewItem: () => void; openNewCustomer: () => void; openFind: () => void }
const Ctx = createContext<QuickActions>({ openQuick: () => undefined, openNew: () => undefined, openNewFor: () => undefined, openNewItem: () => undefined, openNewCustomer: () => undefined, openFind: () => undefined });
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
  /** Which receive-device form opens: the step-by-step wizard (default) or the classic one-page form. Remembered on this PC. */
  const [receiveMode, setMode] = useState<ReceiveMode>(getReceiveMode);
  const switchReceive = (m: ReceiveMode) => { setReceiveMode(m); setMode(m); setNewOpen(true); };
  /** «جهاز جديد لنفس العميل»: the customer the intake form is pre-filled with (the device stays empty) */
  const [newFor, setNewFor] = useState<CustomerBrief | null>(null);
  const [itemOpen, setItemOpen] = useState(false);
  const [itemMode, setIMode] = useState<ItemMode>(getItemMode);   // new item: step-by-step wizard (default) or the classic form; remembered on this PC
  const switchItem = (m: ItemMode) => { setItemMode(m); setIMode(m); setItemOpen(true); };
  const [customerOpen, setCustomerOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  /** A device was just received: show its number first, then go on to its details. */
  const [received, setReceived] = useState<{ id: number; code: string; model: string | null; customer: string | null } | null>(null);
  const openQuick = () => setQuickOpen(true);
  const openNew = () => { setNewFor(null); setNewOpen(true); };
  const openNewFor = (customer: CustomerBrief) => { setNewFor(customer); setNewOpen(true); };
  const openNewItem = () => setItemOpen(true);
  const openNewCustomer = () => setCustomerOpen(true);
  const openFind = () => setFindOpen(true);
  useHotkey(KEYS.quick, openQuick);
  useHotkey(KEYS.newRepair, openNew);
  useHotkey(KEYS.newItem, openNewItem);
  useHotkey(KEYS.newCustomer, openNewCustomer);
  useHotkey(KEYS.findDevice, openFind);
  return (
    <Ctx.Provider value={{ openQuick, openNew, openNewFor, openNewItem, openNewCustomer, openFind }}>
      {children}
      <QuickRepairDialog open={quickOpen} onOpenChange={setQuickOpen} />
      <CustomerFormDialog open={customerOpen} onOpenChange={setCustomerOpen} customer={null} />
      <NewItemWizard open={itemOpen && itemMode === 'wizard'} onOpenChange={setItemOpen} onUseClassic={() => switchItem('classic')} />
      <ItemFormDialog open={itemOpen && itemMode === 'classic'} onOpenChange={setItemOpen} item={null} onUseWizard={() => switchItem('wizard')} />
      <FindDeviceDialog open={findOpen} onOpenChange={setFindOpen} onOpenDetails={(id) => { setFindOpen(false); navigate(`/repairs?open=${id}`); }} />
      <ReceiveWizard open={newOpen && receiveMode === 'wizard'} onOpenChange={setNewOpen} customer={newFor} onUseClassic={() => switchReceive('classic')}
        onCreated={(id, code, info) => setReceived({ id, code, model: info?.model ?? null, customer: info?.customer ?? null })} />
      <NewRepairDialog open={newOpen && receiveMode === 'classic'} onOpenChange={setNewOpen} customer={newFor} onUseWizard={() => switchReceive('wizard')}
        onCreated={(id, code, info) => setReceived({ id, code, model: info?.model ?? null, customer: info?.customer ?? null })} />
      <DeviceReceivedDialog deviceCode={received?.code ?? null} model={received?.model ?? null} customer={received?.customer ?? null} onClose={() => { if (received) navigate(`/repairs?open=${received.id}`); setReceived(null); }} />
    </Ctx.Provider>
  );
}
