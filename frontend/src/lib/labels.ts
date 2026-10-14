import { REPAIR_STATUS_LABEL, type RepairStatus, type StockStatus } from '@shared/types/enums';

export { REPAIR_STATUS_LABEL };
export const STATUS_ORDER: RepairStatus[] = ['in_repair', 'ready', 'delivered'];

/** Tailwind classes per status (badge) — kept in one place so the table, the filters and the details agree. */
export const STATUS_STYLE: Record<RepairStatus, { badge: string; dot: string }> = {
  in_repair: { badge: 'bg-warning-soft text-warning', dot: 'bg-warning' },
  ready: { badge: 'bg-info-soft text-info', dot: 'bg-info' },
  delivered: { badge: 'bg-success-soft text-success', dot: 'bg-success' },
};

export const STOCK_LABEL: Record<StockStatus, string> = { ok: 'متوفر', low: 'منخفض', out: 'نافد' };
export const STOCK_STYLE: Record<StockStatus, string> = {
  ok: 'bg-success-soft text-success', low: 'bg-warning-soft text-warning', out: 'bg-danger-soft text-danger',
};
