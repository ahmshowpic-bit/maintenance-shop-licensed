# مسار Claude 2 — العملاء (/customers) والموردين (/suppliers)

اقرأ أولاً `docs/PLAN.md` (القواعد الملزمة) ثم `docs/STEP2_DESIGN.md` (خصوصاً "مديونية كل مورد" وقاعدتي 2ب و3). أنت مسؤول عن القسمين **بالكامل: باك إند + واجهة**.

## الوضع الحالي
- الجداول موجودة (`customers`, `suppliers`, `supplier_purchases`, `supplier_payments`, `supplier_payment_allocations`) + view `v_supplier_balances` + triggers (تزيد `paid_amount` وتمنع الدفع الزائد).
- `parties.repository.ts` فيه `CustomerRepository` و`SupplierRepository` و`SupplierPurchaseRepository` و`SupplierPaymentRepository` (راجعها).
- `CustomerService` فيه `resolve/getMany/searchIds` فقط (تستخدمها الصيانة؛ لا تغيّر توقيعها).
- Stubs جاهزة لك: `customers.routes.ts` (يرجع Router فارغ)، `suppliers.service.ts` + `suppliers.module.ts` (متسجّلين في container على `/api/suppliers`)، والصفحتين `CustomersPage.tsx` و`SuppliersPage.tsx` (Stub).

## ملفاتك (المسموح لك فقط)
- `backend/src/modules/parties/**`
- `shared/types/parties.ts` (ملف جديد)
- `frontend/src/modules/customers/**`، `frontend/src/modules/suppliers/**`
- `frontend/src/api/customers.ts`، `frontend/src/api/suppliers.ts` (جديدين)
- `tests/parties_smoke.ts`، `frontend/tests/parties.test.ts`
- `backend/src/migrations/009_*.sql` (فقط لو لزم)
- `docs/progress/parties.md`

## المطلوب — العملاء (/api/customers)
- قائمة بترقيم وبحث (اسم/هاتف)، إنشاء، تعديل، حذف ناعم (يُرفض أو يُحذف ناعماً حسب وجود عمليات صيانة؛ اتبع نمط الصيانة).
- صفحة تفاصيل/حوار العميل: بياناته + **عمليات الصيانة الخاصة به** وإجمالي ما دفعه والمتبقي عليه. (اقرأ بيانات الصيانة عبر استعلام SELECT/view `v_repair_financials` من داخل مودولك أو بطلب `GET /api/repairs?customerId=` من الواجهة؛ **لا تعدّل `modules/devices`**.)
- الاحتفاظ بـ `resolve/getMany/searchIds` كما هي.

## المطلوب — الموردين (/api/suppliers)
- موردون: قائمة مع **المديونية** (`SupplierWithBalance` من `v_supplier_balances`)، بحث، إنشاء/تعديل/حذف ناعم.
- **فاتورة شراء (سطر = صنف، كما في البرنامج القديم):** تُنشأ بكامل قيمتها (مديونية). حقل "المدفوع الآن" لو > 0 ⇒ `supplier_payments` + allocation على نفس الفاتورة + `treasury.postSupplierPayment(...)` (يخرج من رأس المال) — **كله في Transaction واحدة** (قاعدة 2ب).
- لو الفاتورة مرتبطة بصنف مخزون (`itemId`): استدعِ `inventory.receivePurchase({...})` ليدخل المخزون (حركة `purchase_receipt`)، في نفس الـ Transaction. `itemId` اختياري (يجوز اسم صنف حر).
- **سداد مورد (قاعدة 3):** مبلغ يُوزَّع على الفواتير غير المسددة من الأقدم (`listOpenOldestFirst`)، يُرفض ما يزيد عن المديونية، + `treasury.postSupplierPayment`.
- كشف حساب المورد: الفواتير، الدفعات، الإجمالي/المدفوع/المتبقي.
- حذف فاتورة: (قرّر بما يناسب نمط الدفاتر غير القابلة للتعديل؛ لو معقد، اسمح بالحذف الناعم لفاتورة بلا دفعات فقط) ووثّق قرارك في `docs/progress/parties.md`.
- ابحث عن صنف المخزون في الواجهة عبر `inventoryApi.searchItems` الموجود (للقراءة فقط).

## المطلوب — الواجهة
- `CustomersPage`: جدول + بحث + حوار إضافة/تعديل + تفاصيل العميل وعملياته.
- `SuppliersPage`: بطاقات (إجمالي المديونية، عدد الموردين) + جدول الموردين مع المديونية + حوارات: مورد جديد، فاتورة شراء (مع اختيار صنف اختياري و"المدفوع الآن")، سداد، كشف حساب.
- نفس شكل الصيانة (Card/Dialog/Table/Badge) والمبالغ بـ `MoneyInput` وتنسيق `lib/money.ts`.

## الاختبار
`tests/parties_smoke.ts`: فاتورة بدون دفع (مديونية = الإجمالي)، فاتورة بدفع جزئي (رصيد الخزنة ينقص)، سداد يوزَّع على الأقدم، رفض الدفع الزائد، فاتورة بصنف تزيد كمية المخزون، مطابقة `v_supplier_balances`.

## قبل التسليم
`npm run typecheck` + `node scripts/run-smoke.mjs` ينجحان، وحدّث `docs/progress/parties.md`، ثم سلّم zip بالملفات الجديدة/المعدّلة فقط.
