import { ArrowDownToLine, ArrowUpFromLine, CircleDollarSign, Landmark, Package, Scale, Truck, Undo2, Wrench, type LucideIcon } from 'lucide-react';

const IN = 'bg-success-soft text-success';
const OUT = 'bg-danger-soft text-danger';
const LINK = 'bg-info-soft text-info';
const WARN = 'bg-warning-soft text-warning';
const NEUTRAL = 'bg-background text-muted';

/** An icon and colour per kind of movement, so a ledger row reads at a glance: green in, red out, blue transfer, grey correction. */
const VISUAL: Record<string, { Icon: LucideIcon; chip: string }> = {
  repair_collection: { Icon: Wrench, chip: IN },
  repair_adjustment: { Icon: Wrench, chip: WARN },
  repair_reversal: { Icon: Undo2, chip: OUT },
  withdraw: { Icon: ArrowUpFromLine, chip: OUT },
  deposit: { Icon: ArrowDownToLine, chip: IN },
  transfer_to_capital: { Icon: Landmark, chip: LINK },
  profit_transfer: { Icon: Landmark, chip: LINK },
  adjustment: { Icon: Scale, chip: NEUTRAL },
  stock_purchase: { Icon: Package, chip: OUT },
  supplier_payment: { Icon: Truck, chip: OUT },
};
export const kindVisual = (kind: string): { Icon: LucideIcon; chip: string } => VISUAL[kind] ?? { Icon: CircleDollarSign, chip: NEUTRAL };
