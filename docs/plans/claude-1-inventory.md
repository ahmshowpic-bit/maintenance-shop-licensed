# مسار Claude 1 — قسم المخزون (/inventory)

اقرأ أولاً `docs/PLAN.md` (القواعد الملزمة) ثم `docs/STEP2_DESIGN.md`. أنت المسؤول عن قسم المخزون **بالكامل: باك إند + واجهة**.

## الوضع الحالي
- الجداول موجودة (`categories`, `device_models`, `items`, `item_compatible_models`, `stock_movements`, views, FTS).
- الباك إند الموجود **جزئي**: `inventory.routes.ts` فيه فقط `GET /items/search` و`GET /categories` (لخدمة منتقي القطع في الصيانة). الـ repositories (`ItemRepository`, `CategoryRepository`, `DeviceModelRepository`, `StockMovementRepository`) شبه كاملة، والـ service ناقص.
- الواجهة: `InventoryPage.tsx` مجرد Stub. `frontend/src/api/inventory.ts` فيه `searchItems` و`categories` فقط (لا تغيّر توقيعهم، الصيانة تستخدمهم).

## ملفاتك (المسموح لك فقط)
- `backend/src/modules/inventory/**`
- `shared/types/inventory.ts` (توسعة فقط، لا تكسر `Category` و`ItemSearchResult` و`ItemSearchQuery`)
- `frontend/src/modules/inventory/**`، `frontend/src/api/inventory.ts`
- `tests/inventory_smoke.ts`، `frontend/tests/inventory.test.ts`
- `backend/src/migrations/008_*.sql` (فقط لو لزم)
- `docs/progress/inventory.md`

## المطلوب (الباك إند — mounted at /api/inventory)
- الأصناف: قائمة بترقيم وبحث وفلاتر (تصنيف، حالة المخزون out/low/ok)، تفاصيل صنف، إنشاء، تعديل، حذف ناعم (soft delete). الكمية **لا تُعدَّل مباشرة** أبداً: كل تغيير عبر `stock_movements`.
- إنشاء صنف بكمية افتتاحية → حركة `opening_balance`.
- **تسوية/جرد:** حركة `adjustment` بسبب وملاحظة (الخدمة تحسب الفرق من الكمية المطلوبة).
- **شراء من رأس المال (قاعدة 2أ، بدون مورد):** حركة `purchase_receipt` بـ `refType:'manual'` + `treasury.postStockPurchase(...)` داخل نفس الـ Transaction. لا ينشئ `supplier_purchases`. (الـ service صار فيه `tx` و`treasury` في الـ constructor.)
- سجل حركات الصنف (`listByItem`).
- التصنيفات: إضافة/تعديل/ترتيب/تعطيل (التصنيفات `isSystem` لا تُحذف).
- موديلات الأجهزة (`device_models`) + ربط الصنف بالموديلات المتوافقة، مع بحث/اقتراحات.
- الشركات (brand): اقتراحات من `DISTINCT brand`.
- إحصائيات اللوحة (`StockStats`: عدد الأصناف، القطع، قيمة المخزون، النافد، المنخفض، الشاشات) وتنبيهات `StockAlert`.
- فحص سلامة اختياري `findDrift()`.
- حافظ على: `getPartsForRepair/consumeForRepair/returnFromRepair/search/listCategories/receivePurchase` بنفس التوقيعات.

## المطلوب (الواجهة — الصفحة `InventoryPage`)
- بطاقات ملخص (StockStats) + تنبيهات النقص.
- جدول الأصناف: بحث فوري، فلتر تصنيف وحالة المخزون، ألوان حالة (نافد/منخفض/متاح)، ترقيم.
- حوار إضافة/تعديل صنف (الاسم، التصنيف، الشركة، الكود الداخلي، الحد الأدنى، سعر الجملة، سعر البيع، الحالة جديدة/مجددة/مستعملة، الأصل أصلي/تجاري، لحقول الشاشات: النوع + إطار، الموديلات المتوافقة).
- أزرار: شراء من رأس المال، تسوية كمية، سجل الحركات.
- إدارة التصنيفات (حوار صغير).
- حذف مع تأكيد.
- استخدم مكونات `components/ui` و`MoneyInput` و`StatusBadge` الموجودة، وضع المكونات الجديدة داخل `modules/inventory/`.

## الاختبار
`tests/inventory_smoke.ts`: إنشاء صنف + رصيد افتتاحي، تسوية، شراء من رأس المال (يخفض رصيد الخزنة بالمبلغ)، رفض سحب كمية أكبر من المتاح، سجل الحركات، `findDrift() == []`.

## قبل التسليم
`npm run typecheck` + `node scripts/run-smoke.mjs` ينجحان، وحدّث `docs/progress/inventory.md`، ثم سلّم zip بالملفات الجديدة/المعدّلة فقط.
