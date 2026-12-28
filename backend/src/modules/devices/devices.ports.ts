/**
 * What the devices module needs from OTHER modules. devices never touches their tables or repositories:
 * it only calls these ports, which the inventory / treasury / parties SERVICES implement (structural typing,
 * so those modules do not import anything from devices). Wiring happens in backend/src/container.ts.
 *
 * Every method that writes MUST be called inside TransactionManager.run() (the repositories enforce it).
 */
import type { Piastres } from '../../core/utils/money';

// ---- inventory -----------------------------------------------------------------------------------
export interface PartForRepair { id: number; name: string; quantity: number; sellPrice: Piastres; purchasePrice: Piastres; kind?: 'part' | 'tool' | 'consumable' }
export interface PartLine { itemId: number; quantity: number; costAtTime: Piastres }
export interface InventoryPort {
  /** Live (not deleted) items only; unknown/deleted ids are simply absent from the result. */
  getPartsForRepair(itemIds: number[]): PartForRepair[];
  /** stock_movements 'repair_usage' (−qty), ref = repair. Aborts the transaction if stock would go negative. */
  consumeForRepair(repairId: number, lines: PartLine[]): void;
  /** stock_movements 'repair_return' (+qty), ref = repair. Works even if the item was deleted meanwhile. */
  returnFromRepair(repairId: number, lines: PartLine[], note?: string): void;
}

// ---- parties -------------------------------------------------------------------------------------
export interface CustomerSummary { id: number; name: string; phone: string | null }
export type CustomerRef = { id: number } | { name: string; phone?: string | null };
export interface CustomerPort {
  /** By id (404 if missing), or by phone/name → reuse the existing customer, else create one. */
  resolve(ref: CustomerRef): CustomerSummary;
  /** Includes soft-deleted customers so old repairs keep their name. */
  getMany(ids: number[]): Map<number, CustomerSummary>;
  /** Customers whose name/phone matches the text (used so the repairs search can find "أحمد" or "0100…"). */
  searchIds(q: string, limit?: number): number[];
}

// ---- treasury ------------------------------------------------------------------------------------
export interface TreasuryPort {
  /** Net amounts already posted to the two ledgers for this repair (ref_type = 'repair'). */
  postedForRepair(repairId: number): { capital: Piastres; profit: Piastres };
  /**
   * Appends signed delta rows (never edits old rows). 'sync' = rule 1 (collection/adjustment);
   * 'reversal' = delete-repair with reverse_money. Zero deltas are skipped.
   */
  postRepairDelta(a: { repairId: number; capital: Piastres; profit: Piastres; mode: 'sync' | 'reversal'; note?: string }): void;
  balances(): { capital: Piastres; profit: Piastres };
}
