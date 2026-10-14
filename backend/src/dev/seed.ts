import type { Container } from '../container';
import { CategoryRepository, DeviceModelRepository, ItemRepository, StockMovementRepository } from '../modules/inventory/inventory.repository';
import type { Db, DbCapabilities } from '../core/database/connection';

/** DEV ONLY demo data (names follow the owner's old program: "<model> <part type>"). */
type Row = [name: string, category: string, brand: string, models: string[], costEgp: number, sellEgp: number, qty: number, min: number, screen?: boolean];
const ITEMS: Row[] = [
  ['Samsung A13 شاشة', 'شاشة', 'Samsung', ['A13', 'M13'], 450, 750, 1, 1, true],
  ['Samsung A21S شاشة', 'شاشة', 'Samsung', ['A21S'], 420, 700, 1, 1, true],
  ['Samsung A05S شاشة', 'شاشة', 'Samsung', ['A05S'], 400, 650, 1, 1, true],
  ['Samsung A12 شاشة', 'شاشة', 'Samsung', ['A12', 'A125', 'M12'], 380, 650, 5, 1, true],
  ['Infinix X6512 شاشة', 'شاشة', 'Infinix', ['X6512'], 300, 550, 4, 1, true],
  ['Infinix X612 شاشة', 'شاشة', 'Infinix', ['X612'], 280, 500, 0, 1, true],
  ['Oppo A15 شاشة', 'شاشة', 'Oppo', ['A15', 'A15S'], 330, 600, 3, 1, true],
  ['Oppo A16 شاشة', 'شاشة', 'Oppo', ['A16', 'A16S'], 340, 620, 2, 1, true],
  ['Oppo A52 شاشة', 'شاشة', 'Oppo', ['A52', 'A72'], 360, 650, 0, 1, true],
  ['Honor X6A شاشة', 'شاشة', 'Honor', ['X6A'], 320, 580, 0, 1, true],
  ['Nokia 105 شاشة', 'شاشة', 'Nokia', ['105', '105 2019'], 120, 250, 6, 2, true],
  ['Apple 7 plus شاشة', 'شاشة', 'Apple', ['iPhone 7 Plus'], 600, 1100, 2, 1, true],
  ['REDMI 9 بطارية', 'بطارية', 'Xiaomi', ['Redmi 9'], 150, 300, 0, 2],
  ['Vivo Y33S بطارية', 'بطارية', 'Vivo', ['Y33S'], 160, 320, 0, 2],
  ['Samsung A12 بطارية', 'بطارية', 'Samsung', ['A12', 'A125', 'M12'], 140, 280, 5, 2],
  ['Huawei Y7 2019 بطارية', 'بطارية', 'Huawei', ['Y7 2019'], 130, 270, 3, 2],
  ['Type-C سوكت شحن عام', 'سوكت شحن', 'عام', ['Type-C'], 25, 80, 12, 4],
  ['Samsung A12 سماعة مكالمة', 'سماعة', 'Samsung', ['A12', 'A125'], 30, 90, 4, 2],
];

export function seedItems(c: Container, db: Db, caps: Pick<DbCapabilities, 'fts5Trigram'>): void {
  const cats = new CategoryRepository(db), models = new DeviceModelRepository(db), items = new ItemRepository(db, caps), stock = new StockMovementRepository(db);
  c.tx.run(() => {
    for (const [name, cat, brand, mods, cost, sell, qty, min, screen] of ITEMS) {
      const id = items.create({
        name, brand, categoryId: cats.listActive().find((x) => x.name === cat)!.id, purchasePrice: cost * 100, sellPrice: sell * 100,
        minQuantity: min, compatibleModelIds: mods.map((m) => models.findOrCreate(m, brand)),
        ...(screen ? { screenType: 'Original', hasFrame: false } : {}),
      });
      if (qty > 0) stock.append({ itemId: id, changeQty: qty, reason: 'opening_balance', priceAtTime: cost * 100, refType: null, refId: null, note: null });
    }
  });
}

export function seedRepairs(c: Container): void {
  const find = (q: string) => c.services.inventory.search({ q, limit: 1 })[0]!.id;
  const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
  const d = c.services.devices;
  d.create({ customer: { name: 'أحمد علي', phone: '01012345678' }, deviceType: 'موبايل', deviceModel: 'Samsung A12', problem: 'الشاشة مكسورة',
    parts: [{ itemId: find('samsung a12 شاشة'), quantity: 1 }], laborCost: 10000, discount: 0, paidNow: 75000, status: 'delivered', notes: null, receivedAt: daysAgo(6) });
  d.create({ customer: { name: 'منى سعيد', phone: '01199999999' }, deviceType: 'موبايل', deviceModel: 'Oppo A15', problem: 'لا يشحن',
    parts: [{ itemId: find('سوكت شحن'), quantity: 1 }], laborCost: 15000, discount: 0, paidNow: 10000, status: 'ready', notes: null, receivedAt: daysAgo(3) });
  d.create({ customer: { name: 'محمود حسن', phone: '01234567890' }, deviceType: 'موبايل', deviceModel: 'Redmi 9', problem: 'البطارية تفرغ بسرعة',
    parts: [], laborCost: 20000, discount: 0, paidNow: 0, status: 'in_repair', notes: 'العميل سيعود الخميس', receivedAt: daysAgo(2) });
  d.create({ customer: { name: 'سارة إبراهيم', phone: '01555555555' }, deviceType: 'موبايل', deviceModel: 'iPhone 7 Plus', problem: 'شاشة + بصمة',
    parts: [{ itemId: find('apple 7 plus'), quantity: 1 }], laborCost: 25000, discount: 5000, paidNow: 50000, status: 'in_repair', notes: null, receivedAt: daysAgo(1) });
  d.create({ customer: { name: 'أحمد علي', phone: '01012345678' }, deviceType: 'لابتوب', deviceModel: 'HP 15', problem: 'تنظيف وتغيير معجون',
    parts: [], laborCost: 30000, discount: 0, paidNow: 30000, status: 'delivered', notes: null, receivedAt: daysAgo(10) });
  d.create({ customer: { name: 'خالد يوسف', phone: null }, deviceType: 'موبايل', deviceModel: 'Nokia 105', problem: 'الشاشة لا تعمل',
    parts: [{ itemId: find('nokia 105'), quantity: 1 }], laborCost: 5000, discount: 0, paidNow: 0, status: 'ready', notes: null, receivedAt: daysAgo(0) });
}
