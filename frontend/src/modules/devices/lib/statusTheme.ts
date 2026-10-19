import type { RepairStatus } from '@shared/types/enums';
import { CheckCircle2, PackageCheck, Wrench, type LucideIcon } from 'lucide-react';

/**
 * One look per stage so the state is understood at a glance, before any word is read:
 * amber + wrench = being repaired, blue + box = ready and waiting for the customer, green + check = delivered.
 * (Tailwind finds these class names because they are written out in full.)
 */
export const STATUS_THEME: Record<RepairStatus, {
  Icon: LucideIcon;
  header: string;   // the column's solid title bar
  lane: string;     // the column's soft tinted background
  edge: string;     // the card's colored side stripe
  cardBg: string;   // the card's own tint
  chip: string;     // the round icon on the card
}> = {
  in_repair: { Icon: Wrench, header: 'bg-warning text-white', lane: 'bg-warning-soft/70', edge: 'border-s-warning', cardBg: 'bg-card', chip: 'bg-warning-soft text-warning' },
  ready: { Icon: PackageCheck, header: 'bg-info text-white', lane: 'bg-info-soft/80', edge: 'border-s-info', cardBg: 'bg-card', chip: 'bg-info-soft text-info' },
  delivered: { Icon: CheckCircle2, header: 'bg-success text-white', lane: 'bg-success-soft/70', edge: 'border-s-success', cardBg: 'bg-card', chip: 'bg-success-soft text-success' },
};
