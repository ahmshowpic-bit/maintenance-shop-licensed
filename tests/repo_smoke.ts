// Run: npx tsx tests/repo_smoke.ts   (uses node:sqlite through ShimDb; real app uses better-sqlite3-multiple-ciphers)
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ShimDb } from './sqlite-shim';
import { migrate } from '../backend/src/core/database/migrator';
import { TransactionManager } from '../backend/src/core/database/transaction';
import { SequenceRepository } from '../backend/src/core/database/coreRepositories';
import { CategoryRepository, DeviceModelRepository, ItemRepository, StockMovementRepository } from '../backend/src/modules/inventory/inventory.repository';
import { CustomerRepository, SupplierRepository, SupplierPurchaseRepository, SupplierPaymentRepository } from '../backend/src/modules/parties/parties.repository';
import { RepairRepository, RepairItemRepository, RepairPaymentRepository, RepairStatusHistoryRepository } from '../backend/src/modules/devices/devices.repository';
import { CapitalRepository, ProfitRepository } from '../backend/src/modules/treasury/treasury.repository';
import { normalizeSearch, splitModels } from '../backend/src/core/utils/search';
import { egpToPiastres, legacyPoundsToPiastres } from '../backend/src/core/utils/money';
import { AppError } from '../backend/src/core/errors';

const here = path.dirname(fileURLToPath(import.meta.url));
const db: any = new ShimDb();
const caps = { sqliteVersion: 'x', fts5: true, fts5Trigram: true };

// ---- pure utils
assert.equal(normalizeSearch('A 12'), 'a12'); assert.equal(normalizeSearch('a-12'), 'a12');
assert.equal(normalizeSearch('شاشَة آيفون ١٢'), 'شاشهايفون12');
assert.deepEqual(splitModels('A12, A 12 ,a13،  '), ['A12', 'a13']);
assert.equal(egpToPiastres('12.5'), 1250); assert.equal(egpToPiastres(7), 700); assert.throws(() => egpToPiastres('1.234'));
assert.equal(legacyPoundsToPiastres(10.005), 1001); assert.equal(legacyPoundsToPiastres(0.1 + 0.2), 30);

// ---- migrator
// the migrator applies every migration on disk, in order: a pinned count goes stale on every additive migration
const migDir = path.join(here, '../backend/src/migrations');
const migFiles = fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();
const newest = Number(migFiles[migFiles.length - 1].slice(0, 3));
const r1 = migrate({ db, dir: migDir, capabilities: caps });
assert.equal(r1.applied.length, migFiles.length); assert.equal(r1.currentVersion, newest);
assert.equal(migrate({ db, dir: path.join(here, '../backend/src/migrations'), capabilities: caps }).applied.length, 0);
const r2 = migrate({ db: new ShimDb() as any, dir: path.join(here, '../backend/src/migrations'), capabilities: { ...caps, fts5Trigram: false } });
// optional FTS skipped without trigram support: the inventory index (007) and the repairs index (060)
assert.deepEqual(r2.skipped, ['007_search_fts.sql', '060_repairs_search_fts.sql']);

// ---- wiring
const tx = new TransactionManager(db);
const seq = new SequenceRepository(db);
const cats = new CategoryRepository(db), models = new DeviceModelRepository(db);
const items = new ItemRepository(db, caps), stock = new StockMovementRepository(db);
const customers = new CustomerRepository(db), suppliers = new SupplierRepository(db);
const purchases = new SupplierPurchaseRepository(db), spay = new SupplierPaymentRepository(db);
const repairs = new RepairRepository(db, seq), rItems = new RepairItemRepository(db), rPay = new RepairPaymentRepository(db), hist = new RepairStatusHistoryRepository(db);
const capital = new CapitalRepository(db), profit = new ProfitRepository(db);
const code = (e: unknown) => (e as AppError).code;

// ---- guard: writes outside a transaction are refused
assert.throws(() => capital.append({ amount: 100, kind: 'deposit' }), (e) => code(e) === 'TRANSACTION_REQUIRED');

// ---- inventory + search
const screenCat = cats.listActive().find((c) => c.name === 'شاشة')!.id;
const batCat = cats.listActive().find((c) => c.name === 'بطارية')!.id;
const mk = (name: string, cat: number, brand: string, compat: string, qty: number, cost = 10000, sell = 25000, min = 1) => tx.run(() => {
  const id = items.create({ name, categoryId: cat, brand, purchasePrice: cost, sellPrice: sell, minQuantity: min, compatibleModelIds: models.resolveMany(splitModels(compat)) });
  if (qty) stock.append({ itemId: id, changeQty: qty, reason: 'opening_balance', priceAtTime: cost, refType: null, refId: null, note: null });
  return id;
});
const a12 = mk('شاشة A 12 اوريجينال', screenCat, 'Samsung', 'A12, A 12, a13', 5);
const a13 = mk('شاشة A13', screenCat, 'Samsung', 'A13', 0);
const bat = mk('بطارية Note 8', batCat, 'Samsung', 'Note8', 1, 5000, 12000, 2);
assert.equal(tx.run(() => models.findOrCreate('A 12')), tx.run(() => models.findOrCreate('a12')));
assert.deepEqual(items.search({ q: 'a12' }).map((r) => r.id), [a12]);
assert.deepEqual(items.search({ q: 'A-12' }).map((r) => r.id), [a12]);
assert.deepEqual(items.search({ q: 'samsung a13' }).map((r) => r.id).sort(), [a12, a13].sort());   // a12 is "compatible with a13"
assert.equal(items.search({ q: 'a13' })[0]!.id, a13);                                              // exact name match ranks first
assert.deepEqual(items.search({ q: 'a13', inStockOnly: true }).map((r) => r.id), [a12]);
assert.equal(items.search({ q: 'a13' }).find((r) => r.id === a13)!.stockStatus, 'out');
assert.deepEqual(items.search({ q: 'بطاريه' }).map((r) => r.id), [bat]);                           // ة/ه insensitive
assert.deepEqual(items.search({ q: 'note', categoryId: batCat }).map((r) => r.id), [bat]);           // short-token LIKE path
const noFts = new ItemRepository(db, { fts5Trigram: false });
assert.deepEqual(noFts.search({ q: 'a12' }).map((r) => r.id), [a12]);                               // fallback gives same answer

// ---- stock rules
assert.throws(() => tx.run(() => stock.append({ itemId: a12, changeQty: -9, reason: 'repair_usage', priceAtTime: null, refType: null, refId: null, note: null })), (e) => code(e) === 'INSUFFICIENT_STOCK');
assert.equal(items.getById(a12)!.quantity, 5);
assert.deepEqual(stock.findDrift(), []);

// ---- parties
const cust = customers.create({ name: 'عميل', phone: '0100 123-4567' });
assert.equal(customers.findByPhone('01001234567')!.id, cust);
const sup = suppliers.create({ name: 'مورد' });
const inv = (d: string, qty: number) => tx.run(() => purchases.create({ supplierId: sup, itemId: a12, itemName: 'x', quantity: qty, unitCost: 1000, purchasedAt: d }));
const p1 = inv('2026-01-01T00:00:00Z', 10), p2 = inv('2026-02-01T00:00:00Z', 5);          // 10 000 + 5 000
// supplier payment of 12 000 allocated oldest-first (this loop is what SupplierService will do)
tx.run(() => {
  const pay = spay.create(sup, 12000); let left = 12000;
  for (const inv of purchases.listOpenOldestFirst(sup)) { const a = Math.min(left, inv.remaining); if (a > 0) { spay.allocate(pay, inv.id, a); left -= a; } }
  capital.append({ amount: -12000, kind: 'supplier_payment', refType: 'supplier_payment', refId: pay });
});
assert.deepEqual([purchases.getById(p1)!.paidAmount, purchases.getById(p2)!.paidAmount], [10000, 2000]);
assert.equal(suppliers.getBalance(sup).outstanding, 3000); assert.equal(suppliers.getTotalOutstanding(), 3000);
assert.throws(() => suppliers.assertDeletable(sup), (e) => code(e) === 'SUPPLIER_HAS_DEBT');
assert.throws(() => tx.run(() => { const pay = spay.create(sup, 5000); spay.allocate(pay, p2, 5000); }), (e) => code(e) === 'OVERPAYMENT');
assert.equal(suppliers.getBalance(sup).outstanding, 3000);                                        // rolled back

// ---- repairs: numbering, payments, rule-1 diff posting
const newRepair = () => tx.run(() => repairs.create({ customerId: cust, partsTotal: 25000, laborCost: 5000, discount: 1000 }));
const r1a = newRepair(), r2a = newRepair();
assert.deepEqual([r1a.deviceCode, r2a.deviceCode], ['DV-0001', 'DV-0002']);
tx.run(() => repairs.softDelete(r1a.id));
assert.equal(newRepair().deviceCode, 'DV-0003');                                                  // never reused
assert.throws(() => tx.run(() => repairs.create({ customerId: cust, partsTotal: 100, laborCost: 0, discount: 500 })), (e) => code(e) === 'VALIDATION_ERROR');

tx.run(() => { rItems.add({ repairId: r2a.id, itemId: a12, itemName: 'A12', quantity: 1, priceAtTime: 25000, costAtTime: 10000 });
               stock.append({ itemId: a12, changeQty: -1, reason: 'repair_usage', priceAtTime: 10000, refType: 'repair', refId: r2a.id, note: null }); });
const syncLedger = (repairId: number) => tx.run(() => {          // "target - existing" (what TreasuryService will do)
  const t = repairs.getLedgerTarget(repairId)!;
  const dc = t.targetCapital - capital.sumByRef('repair', repairId), dp = t.targetProfit - profit.sumByRef('repair', repairId);
  if (dc) capital.append({ amount: dc, kind: dc > 0 && capital.sumByRef('repair', repairId) === 0 ? 'repair_collection' : 'repair_adjustment', refType: 'repair', refId: repairId });
  if (dp) profit.append({ amount: dp, kind: dp > 0 && profit.sumByRef('repair', repairId) === 0 ? 'repair_collection' : 'repair_adjustment', refType: 'repair', refId: repairId });
});
const cap0 = capital.balance();
const pay1 = tx.run(() => rPay.add(r2a.id, 4000)); syncLedger(r2a.id);
assert.deepEqual([capital.balance() - cap0, profit.balance()], [4000, 0]);
const pay2 = tx.run(() => rPay.add(r2a.id, 16000)); syncLedger(r2a.id);
assert.deepEqual([capital.balance() - cap0, profit.balance()], [10000, 10000]);
tx.run(() => rPay.update(pay2, { amount: 6000 })); syncLedger(r2a.id);                              // edit payment -> correcting rows only
assert.deepEqual([capital.balance() - cap0, profit.balance()], [10000, 0]);
assert.equal(repairs.getById(r2a.id)!.remaining, 19000);
tx.run(() => rPay.softDelete(pay1)); syncLedger(r2a.id);
assert.deepEqual([capital.balance() - cap0, profit.balance()], [6000, 0]);

// ---- status + delivered_at
tx.run(() => { const c = repairs.changeStatus(r2a.id, 'ready')!; hist.append(r2a.id, c.from, c.to); });
assert.equal(repairs.getById(r2a.id)!.deliveredAt, null);
tx.run(() => { const c = repairs.changeStatus(r2a.id, 'delivered')!; hist.append(r2a.id, c.from, c.to); });
const delivered = repairs.getById(r2a.id)!.deliveredAt; assert.ok(delivered);
assert.equal(tx.run(() => repairs.changeStatus(r2a.id, 'delivered')), null);
assert.equal(hist.listByRepair(r2a.id).length, 2);

// ---- profit rules
assert.throws(() => tx.run(() => profit.append({ amount: -1, kind: 'withdraw' })), (e) => code(e) === 'INSUFFICIENT_BALANCE');
tx.run(() => { profit.append({ amount: 500, kind: 'adjustment' }); const t = profit.append({ amount: -300, kind: 'transfer_to_capital' });
               capital.append({ amount: 300, kind: 'profit_transfer', refType: 'profit_transaction', refId: t }); });
assert.equal(profit.balance(), 200);

// ---- dashboard queries execute and agree with the data
const s = items.getStockStats();
assert.deepEqual([s.distinctItems, s.totalPieces, s.outOfStock, s.screenModels], [3, 5, 1, 2]);   // a12:4 a13:0 bat:1
assert.equal(s.inventoryValue, 4 * 10000 + 5000); assert.equal(s.lowStock, 1);                     // bat: 1 <= min 2
assert.deepEqual(items.getStockAlerts().map((a) => a.name).sort(), ['بطارية Note 8', 'شاشة A13'].sort());
const st = repairs.getStats(); assert.equal(st.repairsCount, 2); assert.equal(st.totalSales, 2 * 29000);
assert.equal(st.operationsProfit, 29000 - 10000 + 29000);
assert.equal(repairs.outstandingByCustomer()[0]!.outstanding, st.outstandingTotal);
assert.deepEqual(repairs.countByStatus(), { in_repair: 1, ready: 0, delivered: 1 });
console.log('repo_smoke: ALL OK');
