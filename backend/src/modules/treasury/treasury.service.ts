import { AppError } from '../../core/errors';
import type { SettingsRepository } from '../../core/database/coreRepositories';
import type { TransactionManager } from '../../core/database/transaction';
import type { Piastres } from '../../core/utils/money';
import type { CapitalEntry, DrawerShortDetails, FundSource, ProfitEntry, TreasurySummary } from '../../../../shared/types/treasury';
import { cairoMonthRange } from './monthRange';
import type { CapitalRepository, ProfitRepository } from './treasury.repository';
import type { LedgerListParams } from './types';

const CAPITAL_TARGET_KEY = 'capital_target';
const egp = (p: number): string => (p / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });

/**
 * STEP 3 SCOPE: repair-related postings + balances. Step 5 (treasury section) adds deposits, withdrawals,
 * adjustments, profit transfers and reports to this class.
 */
export class TreasuryService {
  /**
   * `strictDrawer` (ON in the real program): stock and supplier money may only leave a drawer that covers it (see ensureDrawerCovers).
   * It is a switch because the older ledger tests deliberately spend from an empty drawer to check the arithmetic; the drawer rules
   * have their own test (tests/drawer_smoke.ts) that turns it on.
   */
  constructor(private readonly capital: CapitalRepository, private readonly profit: ProfitRepository, private readonly tx?: TransactionManager, private readonly opts: { strictDrawer?: boolean; settings?: SettingsRepository } = {}) {}

  /**
   * Call INSIDE the transaction, right before posting a stock purchase / supplier payment of `amount`.
   * The drawer covers it → nothing happens. Short and no `fundFrom` → refused (409 INSUFFICIENT_BALANCE with DrawerShortDetails), so the money
   * cycle can never go negative by accident. Short and `fundFrom` given → the MISSING part only is brought in as visible rows:
   *   'external' → a capital deposit «تمويل من خارج الدرج» · 'profit' → a profit→capital transfer (refused if the profits do not cover it).
   */
  ensureDrawerCovers(amount: Piastres, fundFrom: FundSource | undefined, what: string): void {
    if (!this.opts.strictDrawer || amount <= 0) return;
    const drawer = this.capital.balance();
    const shortfall = amount - drawer;
    if (shortfall <= 0) return;
    if (!fundFrom) {
      const details: DrawerShortDetails = { reason: 'drawer_short', shortfall, drawer, profit: this.profit.balance() };
      throw new AppError('INSUFFICIENT_BALANCE', `الدرج فيه ${egp(Math.max(drawer, 0))} والمطلوب ${egp(amount)}: ناقص ${egp(shortfall)}`, 409, details);
    }
    if (fundFrom === 'external') {
      this.capital.append({ amount: shortfall, kind: 'deposit', note: `تمويل من خارج الدرج (${what})` });
      return;
    }
    this.assertProfitCovers(shortfall);
    const profitId = this.profit.append({ amount: -shortfall, kind: 'transfer_to_capital', note: `تمويل ${what}` });
    this.capital.append({ amount: shortfall, kind: 'profit_transfer', note: `تمويل ${what} من الأرباح`, refType: 'profit_transaction', refId: profitId });
  }

  postedForRepair(repairId: number): { capital: Piastres; profit: Piastres } {
    return { capital: this.capital.sumByRef('repair', repairId), profit: this.profit.sumByRef('repair', repairId) };
  }

  /**
   * mode 'sync'     → first positive posting is 'repair_collection', everything after is 'repair_adjustment'.
   * mode 'reversal' → 'repair_reversal' (delete repair with reverse_money).
   * Rows are appended with ref = the repair; nothing already posted is edited or removed.
   */
  postRepairDelta(a: { repairId: number; capital: Piastres; profit: Piastres; mode: 'sync' | 'reversal'; note?: string }): void {
    const kind = (delta: Piastres, alreadyPosted: Piastres) =>
      a.mode === 'reversal' ? 'repair_reversal' as const : delta > 0 && alreadyPosted === 0 ? 'repair_collection' as const : 'repair_adjustment' as const;
    if (a.capital !== 0) {
      this.capital.append({ amount: a.capital, kind: kind(a.capital, this.capital.sumByRef('repair', a.repairId)), note: a.note ?? null, refType: 'repair', refId: a.repairId });
    }
    if (a.profit !== 0) {
      this.profit.append({ amount: a.profit, kind: kind(a.profit, this.profit.sumByRef('repair', a.repairId)), note: a.note ?? null, refType: 'repair', refId: a.repairId });
    }
  }

  balances(): { capital: Piastres; profit: Piastres } {
    return { capital: this.capital.balance(), profit: this.profit.balance() };
  }

  // ---- FROZEN CONTRACT (used by the suppliers section; Claude 3 may extend the class but must keep this signature) ----

  /** A payment to a supplier leaves capital: appends a NEGATIVE 'supplier_payment' row referencing the payment. Run inside a transaction. */
  postSupplierPayment(a: { paymentId: number; amount: Piastres; note?: string | null }): number {
    return this.capital.append({ amount: -Math.abs(a.amount), kind: 'supplier_payment', note: a.note ?? null, refType: 'supplier_payment', refId: a.paymentId });
  }

  /** Rule 2a: stock bought straight from capital (no supplier). NEGATIVE 'stock_purchase' row referencing the stock movement. Run inside a transaction. */
  postStockPurchase(a: { stockMovementId: number; amount: Piastres; note?: string | null }): number {
    return this.capital.append({ amount: -Math.abs(a.amount), kind: 'stock_purchase', note: a.note ?? null, refType: 'stock_movement', refId: a.stockMovementId });
  }

  // ---- treasury section (capital + profits screens) ------------------------------------------------------

  private run<T>(fn: () => T): T {
    if (!this.tx) throw new Error('TreasuryService needs a TransactionManager for writes');
    return this.tx.run(fn);
  }
  private result(entryId: number): { entryId: number; capital: Piastres; profit: Piastres } { return { entryId, ...this.balances() }; }

  summary(now: Date = new Date()): TreasurySummary {
    const { from, to } = cairoMonthRange(now);
    const abs = Math.abs;
    return {
      monthStart: from,
      capital: {
        balance: this.capital.balance(),
        monthDeposits: this.capital.sumByKind('deposit', from, to),
        monthWithdrawals: abs(this.capital.sumByKind('withdraw', from, to)),
        monthStockSpend: abs(this.capital.sumByKind('stock_purchase', from, to) + this.capital.sumByKind('supplier_payment', from, to)),
        target: this.capitalTarget(),
      },
      profit: {
        balance: this.profit.balance(),
        monthEarned: this.profit.sumByKind('repair_collection', from, to) + this.profit.sumByKind('repair_adjustment', from, to) + this.profit.sumByKind('repair_reversal', from, to),
        monthWithdrawn: abs(this.profit.sumByKind('withdraw', from, to)),
        monthTransferred: abs(this.profit.sumByKind('transfer_to_capital', from, to)),
      },
    };
  }

  /**
   * The FIXED capital the owner decided on (piastres), or null when none is set. It is a number the owner states, not a sum:
   * the real money (drawer + stock at cost) is compared against it, and the difference shows as a deficit or a surplus
   * until the owner settles it (deposit / withdraw) or moves the number itself.
   */
  capitalTarget(): Piastres | null {
    const raw = this.opts.settings?.get(CAPITAL_TARGET_KEY);
    if (raw === undefined || raw === '') return null;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }

  /** Sets (or, with null, clears) the fixed capital. Not a money movement, so it never touches the ledgers. */
  setCapitalTarget(a: { amount: Piastres | null }): { target: Piastres | null } {
    if (!this.opts.settings) throw new Error('TreasuryService needs a SettingsRepository to keep the capital target');
    this.opts.settings.set(CAPITAL_TARGET_KEY, a.amount === null ? '' : String(a.amount));
    return { target: this.capitalTarget() };
  }

  capitalPage(p: LedgerListParams): { rows: CapitalEntry[]; total: number } { return this.capital.page(p); }
  profitPage(p: LedgerListParams): { rows: ProfitEntry[]; total: number } { return this.profit.page(p); }

  /** Capital in: the owner puts money into the shop. */
  deposit(a: { amount: Piastres; note?: string | null }) {
    return this.run(() => this.result(this.capital.append({ amount: Math.abs(a.amount), kind: 'deposit', note: a.note ?? null })));
  }

  /** Capital out. Refused above the capital balance (stock purchases and supplier payments already reduced it). */
  withdraw(a: { amount: Piastres; note?: string | null }) {
    return this.run(() => {
      const bal = this.capital.balance();
      if (a.amount > bal) throw new AppError('INSUFFICIENT_BALANCE', `المبلغ (${egp(a.amount)}) أكبر من رصيد رأس المال (${egp(bal)})`, 409);
      return this.result(this.capital.append({ amount: -a.amount, kind: 'withdraw', note: a.note ?? null }));
    });
  }

  /** "Set the balance to X": books the difference (X − current) as an adjustment row. */
  adjustCapital(a: { newBalance: Piastres; note?: string | null }) {
    return this.run(() => {
      const diff = a.newBalance - this.capital.balance();
      if (diff === 0) throw new AppError('VALIDATION_ERROR', 'الرصيد الجديد مساوٍ للرصيد الحالي', 422);
      return this.result(this.capital.append({ amount: diff, kind: 'adjustment', note: a.note ?? null }));
    });
  }

  /** Profit out to the owner's pocket. Rule 6: never above the profit balance. */
  withdrawProfit(a: { amount: Piastres; note?: string | null }) {
    return this.run(() => {
      this.assertProfitCovers(a.amount);
      return this.result(this.profit.append({ amount: -a.amount, kind: 'withdraw', note: a.note ?? null }));
    });
  }

  /** Profit → capital: a negative profit row and the matching positive capital row (which points at it), in ONE transaction. */
  transferProfitToCapital(a: { amount: Piastres; note?: string | null }) {
    return this.run(() => {
      this.assertProfitCovers(a.amount);
      const profitId = this.profit.append({ amount: -a.amount, kind: 'transfer_to_capital', note: a.note ?? 'تحويل إلى رأس المال' });
      const capitalId = this.capital.append({ amount: a.amount, kind: 'profit_transfer', note: a.note ?? 'تحويل من الأرباح', refType: 'profit_transaction', refId: profitId });
      return this.result(capitalId);
    });
  }

  adjustProfit(a: { newBalance: Piastres; note?: string | null }) {
    return this.run(() => {
      const diff = a.newBalance - this.profit.balance();
      if (diff === 0) throw new AppError('VALIDATION_ERROR', 'الرصيد الجديد مساوٍ للرصيد الحالي', 422);
      return this.result(this.profit.append({ amount: diff, kind: 'adjustment', note: a.note ?? null }));
    });
  }

  private assertProfitCovers(amount: Piastres): void {
    const bal = this.profit.balance();
    if (amount > bal) throw new AppError('INSUFFICIENT_BALANCE', `المبلغ (${egp(amount)}) أكبر من رصيد الأرباح (${egp(Math.max(bal, 0))})`, 409);
  }
}
