import { AppError } from '../../core/errors';
import { PIN_LIMIT } from '../../../../shared/types/parties';
import type { TransactionManager } from '../../core/database/transaction';
import type { CustomerRepository } from './parties.repository';
import type { CustomerWithStats, PartyInput } from './types';

export interface CustomerSummary { id: number; name: string; phone: string | null }

/**
 * STEP 3 SCOPE: what the repair form needs (find-or-create a customer, display names, search). Step 5 (parties section)
 * adds the customers/suppliers screens, supplier purchases and payments to this file.
 */
export class CustomerService {
  constructor(private readonly customers: CustomerRepository, private readonly tx?: TransactionManager) {}

  /** By id; or by phone (preferred) / name-only → reuse the match, otherwise create. Name-only never merges when a phone is given. */
  resolve(ref: { id: number } | { name: string; phone?: string | null }): CustomerSummary {
    if ('id' in ref) {
      const c = this.customers.getById(ref.id);
      if (!c) throw new AppError('NOT_FOUND', 'العميل غير موجود', 404);
      return { id: c.id, name: c.name, phone: c.phone };
    }
    const name = ref.name.trim();
    const phone = ref.phone?.trim() || null;
    const existing = phone ? this.customers.findByPhone(phone) : this.customers.findByNameNorm(name);
    if (existing) return { id: existing.id, name: existing.name, phone: existing.phone };
    return { id: this.customers.create({ name, phone }), name, phone };
  }

  getMany(ids: number[]): Map<number, CustomerSummary> {
    return new Map(this.customers.findManyByIds(ids).map((c) => [c.id, { id: c.id, name: c.name, phone: c.phone }]));
  }

  searchIds(q: string, limit = 200): number[] {
    return this.customers.list(q, limit).map((c) => c.id);
  }

  // ---- customers section (CRUD + money) ---------------------------------------------------------------

  private run<T>(fn: () => T): T {
    if (!this.tx) throw new Error('CustomerService needs a TransactionManager for writes');
    return this.tx.run(fn);
  }

  list(p: { q?: string; owingOnly?: boolean; limit: number; offset: number }): { rows: CustomerWithStats[]; total: number } { return this.customers.listWithStats(p); }
  summary(): { count: number; owingCount: number; totalRemaining: number } { return this.customers.memo('customers.summary', () => this.customers.summary()); }

  get(id: number): CustomerWithStats {
    const c = this.customers.getWithStats(id);
    if (!c) throw new AppError('NOT_FOUND', 'العميل غير موجود', 404);
    return c;
  }

  /** Pin (تثبيت) or unpin. At most PIN_LIMIT pinned at once: the owner unpins one first. */
  setPinned(id: number, pinned: boolean): CustomerWithStats {
    this.run(() => {
      const c = this.customers.getWithStats(id);
      if (!c) throw new AppError('NOT_FOUND', 'العميل غير موجود', 404);
      if (pinned && c.pinnedAt === null && this.customers.pinnedCount() >= PIN_LIMIT) {
        throw new AppError('CONFLICT', `الحد الأقصى للعملاء المثبّتين ${PIN_LIMIT}: ألغِ تثبيت عميل أولًا.`, 409, { max: PIN_LIMIT });
      }
      this.customers.setPinned(id, pinned);
    });
    return this.get(id);
  }

  create(input: PartyInput): CustomerWithStats {
    const id = this.run(() => {
      if (input.phone && this.customers.phoneTaken(input.phone)) throw new AppError('CONFLICT', 'رقم الهاتف مسجل لعميل آخر', 409);
      return this.customers.create(input);
    });
    return this.get(id);
  }

  update(id: number, patch: Partial<PartyInput>): CustomerWithStats {
    this.run(() => {
      if (!this.customers.getById(id)) throw new AppError('NOT_FOUND', 'العميل غير موجود', 404);
      if (patch.phone && this.customers.phoneTaken(patch.phone, id)) throw new AppError('CONFLICT', 'رقم الهاتف مسجل لعميل آخر', 409);
      this.customers.update(id, patch);
    });
    return this.get(id);
  }

  /** Soft delete. A customer who still owes money cannot be deleted. Old repairs keep showing the name (findManyByIds includes deleted). */
  remove(id: number): void {
    this.run(() => {
      const c = this.customers.getWithStats(id);
      if (!c) throw new AppError('NOT_FOUND', 'العميل غير موجود', 404);
      if (c.remaining > 0) throw new AppError('CONFLICT', 'لا يمكن حذف عميل لديه مبالغ متبقية.', 409);
      this.customers.softDelete(id);
    });
  }
}
