# الخطوة 2 — قاعدة البيانات والطبقة الأساسية

> الحالة: جاهزة للمراجعة. لم أكتب Routes ولا Frontend. القرارات 1–7 والقواعد المالية 1–8 مُطبّقة كما هي؛ الأشياء التي احتجت فيها لاختيار تصميمي مذكورة في قسم **الافتراضات** (القسم 9) وأربعة منها تحتاج قرارك.

## 0. ما الذي تم التحقق منه فعلاً
| الفحص | النتيجة |
|---|---|
| `python3 tests/schema_smoke.py` — تطبيق الـ 7 migrations على SQLite 3.45 + اختبار كل CHECK/Trigger (ledger غير قابل للتعديل، منع السحب الزائد من الأرباح، منع الدفع الزائد للمورد، `delivered_at` يُسجَّل مرة واحدة، منع الكمية السالبة…) | ✅ |
| `tsc --strict --noUncheckedIndexedAccess` على كل ملفات `backend/` و`shared/` | ✅ (مقابل تعريفات مبسّطة للحزم الخارجية) |
| `npx tsx tests/repo_smoke.ts` — يشغّل migrator والـ repositories فعلياً: البحث والترتيب، ترقيم DV بلا إعادة استخدام، قاعدة "المستهدف − الموجود" عند إضافة/تعديل/حذف دفعة، توزيع سداد المورد على الأقدم، كل أرقام اللوحة | ✅ |
| **لم أستطع** تشغيل `better-sqlite3-multiple-ciphers` نفسها (لا إنترنت هنا) | ⚠️ انظر قسم 10 |

---

## 1. ERD نصي

```
                     categories 1───* items *───* device_models        (item_compatible_models)
                                      │ 1
                                      │
                                      * stock_movements  (ledger)  ◄── ref: repair | supplier_purchase | manual

 customers 1───* repairs 1───* repair_items *───1 items
                   │ 1
                   ├──* repair_payments
                   └──* repair_status_history  (ledger)

 suppliers 1───* supplier_purchases *───1 items (اختياري)
     │ 1             │ 1
     │               └──* supplier_payment_allocations *───1 supplier_payments *───1 suppliers
     └──* supplier_payments

 capital_transactions (ledger)   profit_transactions (ledger)
        ▲   ref_type/ref_id (غير مقيّد بـ FK عمداً: مرجع منطقي)
        ├─ 'repair'            → repairs.id
        ├─ 'supplier_payment'  → supplier_payments.id
        ├─ 'stock_movement'    → stock_movements.id
        └─ 'profit_transaction'→ profit_transactions.id   (والعكس 'capital_transaction')

 مستقلة: settings(key,value) · sequences(name,value) · schema_migrations(version,name,checksum,applied_at)
 اختياري: items_fts (FTS5 trigram، external-content على items.search_text)
 Views:   v_repair_financials · v_supplier_balances · v_item_stock_status
```

### العلاقات (كلها `ON DELETE RESTRICT` ما عدا `item_compatible_models.item_id` = CASCADE)
| من | إلى | ملاحظة |
|---|---|---|
| items.category_id | categories.id | |
| item_compatible_models | items / device_models | many-to-many، PK مركّب |
| stock_movements.item_id | items.id | |
| repairs.customer_id | customers.id | NOT NULL |
| repair_items.repair_id / item_id | repairs / items | `item_name`, `price_at_time`, `cost_at_time` لقطة وقت العملية |
| repair_payments.repair_id, repair_status_history.repair_id | repairs.id | |
| supplier_purchases.supplier_id / item_id | suppliers / items | item_id اختياري |
| supplier_payments.supplier_id | suppliers.id | |
| supplier_payment_allocations | supplier_payments / supplier_purchases | `UNIQUE(payment_id, purchase_id)` |

### الفهارس
| الجدول | الفهرس | الغرض |
|---|---|---|
| items | `ux_items_internal_code` UNIQUE جزئي (كود غير فارغ وغير محذوف) | منع تكرار الكود |
| items | `ix_items_category`, `ix_items_stock(quantity,min_quantity)`, `ix_items_brand`, `ix_items_name_norm` (كلها جزئية `deleted_at IS NULL`) | فلتر النوع، التنبيهات، اقتراحات الشركة، ترتيب البحث |
| items | `ix_items_usage(usage_count DESC, name_norm)` | "الأكثر استخداماً" |
| items | `items_fts` (اختياري) | بحث substring سريع |
| item_compatible_models | PK(item_id, model) + `ix_icm_model(model, item)` | الاتجاهان |
| stock_movements | `(item_id, created_at)`, `(ref_type, ref_id)` | سجل القطعة، عكس عملية |
| device_models | `name_norm` UNIQUE | "A 12" = "a12" |
| customers / suppliers | الاسم والهاتف (جزئية) | البحث |
| supplier_purchases | `(supplier_id, purchased_at, id)` + فهرس جزئي للفواتير غير المسدّدة | كشف الحساب، السداد للأقدم |
| supplier_payments | `(supplier_id, paid_at, id)` | |
| supplier_payment_allocations | `(purchase_id)` | |
| repairs | `repair_number` UNIQUE، `device_code` UNIQUE (على كل الصفوف حتى المحذوفة)، `(status, received_at)`, `(customer_id, received_at)`, `(received_at)` | |
| repair_items | `(repair_id)`, `(item_id)` | |
| repair_payments | `(repair_id)` جزئي | |
| repair_status_history | `(repair_id, id)` | |
| capital_transactions / profit_transactions | `(ref_type, ref_id)`, `(created_at)` | "المستهدف − الموجود"، تقارير الفترات |

### ضمانات على مستوى قاعدة البيانات (لا تعتمد على أن الـ Service لن ينسى)
| الضمانة | الآلية |
|---|---|
| الـ ledgers (`stock_movements`, `capital_transactions`, `profit_transactions`, `repair_status_history`, `supplier_payments`, `supplier_payment_allocations`) لا تُعدَّل ولا تُحذف | Triggers `RAISE(ABORT,'LEDGER_IMMUTABLE…')` |
| `items.quantity` = مجموع `stock_movements` ولا يمكن أن يصير سالباً | Trigger يطبّق الحركة + `CHECK(quantity>=0)`؛ والتطبيق لا يكتب العمود أبداً (`ItemRepository.update` لا يقبله) |
| الأرباح لا تُسحب/تُحوَّل بأكثر من رصيدها (قاعدة 6) | Trigger `trg_pt_no_overdraw` |
| لا سداد للمورد فوق المتبقي على الفاتورة (قاعدة 3) | `CHECK(paid_amount BETWEEN 0 AND total_cost)` + Trigger يزيد `paid_amount` |
| `total = parts_total + labor_cost − discount` | CHECK |
| إشارة كل حركة مالية حسب نوعها (deposit موجب، withdraw سالب…) | CHECK |
| `delivered_at` يُسجَّل تلقائياً عند أول "تم التسليم" ثم يتجمّد | Triggers |
| حالة "ملغي" غير موجودة | `CHECK(status IN ('in_repair','ready','delivered'))` |
| DV-0001 و repair_number لا يُعاد استخدامهما | جدول `sequences` (لا `MAX()+1`) |
| أي عملية مالية/مخزنية خارج Transaction تُرفض | `requireTx()` في كل `append/create` |

---

## 2. كيف تُحسب الأرقام

### رصيد رأس المال
`SELECT COALESCE(SUM(amount),0) FROM capital_transactions` — الرصيد **هو** مجموع السجل، لا عمود مخزَّن يمكن أن يتخالف.

| kind | الإشارة | متى |
|---|---|---|
| `deposit` | + | إيداع |
| `withdraw` | − | سحب |
| `adjustment` | ± | ضبط الرصيد: الخدمة تحسب (المطلوب − الحالي) وتسجّل الفرق |
| `stock_purchase` | − | قاعدة 2أ: إجمالي تكلفة الشراء، `ref=stock_movement` |
| `supplier_payment` | − | قاعدة 2ب (المدفوع الآن) وقاعدة 3 (السداد)، `ref=supplier_payment` |
| `repair_collection` / `repair_adjustment` / `repair_reversal` | + / ± / ± | حصّة رأس المال من دفعات العميل، `ref=repair` |
| `profit_transfer` | + | تحويل من الأرباح (مقابله سطر سالب في الأرباح) |

### رصيد الأرباح
`SELECT COALESCE(SUM(amount),0) FROM profit_transactions` — الأنواع: `repair_collection/adjustment/reversal` (حصّة الأرباح من دفعات العميل)، `withdraw` (−)، `transfer_to_capital` (−)، `adjustment`.

### قاعدة 1 (دفعات العميل) — "المستهدف − الموجود"
لكل عملية صيانة، من الـ view `v_repair_financials`:
```
paid_total     = مجموع repair_payments غير المحذوفة
parts_cost     = Σ (quantity × cost_at_time)           ← تكلفة الجملة وقت العملية
target_capital = MIN(paid_total, parts_cost)
target_profit  = MAX(paid_total − parts_cost, 0)
```
عند أي إضافة/تعديل/حذف دفعة تنفّذ الخدمة داخل Transaction واحدة:
```
Δcapital = target_capital − capital_transactions.sumByRef('repair', id)
Δprofit  = target_profit  − profit_transactions.sumByRef('repair', id)
if Δ ≠ 0 → سطر جديد (repair_collection للأول، repair_adjustment بعده)   // لا تعديل ولا حذف لأي سطر قديم
```
مثال (بالجنيه): قطع بيعت بـ 250 وتكلفتها 100، أجرة 50، خصم 10 ⇒ الإجمالي 290.
دفعة 40 ⇒ رأس مال +40. دفعة ثانية 160 ⇒ المدفوع 200: رأس المال يصير 100 (+60) والأرباح 100. تعديل الثانية إلى 60 ⇒ المدفوع 100: رأس المال 100، الأرباح 0 (سطر تصحيح −100). المتبقي دائماً `total − paid_total`.
(هذا السيناريو بالضبط مُختبَر في `repo_smoke.ts`.)

**حذف العملية:** `restore_stock` ⇒ حركات `repair_return` بكمية كل بند. `reverse_money` ⇒ سطر `repair_reversal` في كل من رأس المال والأرباح بقيمة `−sumByRef('repair', id)`، ثم `softDelete`. الخياران مستقلان.

### مديونية كل مورد
`outstanding = Σ(total_cost − paid_amount)` على فواتيره غير المحذوفة (الـ view `v_supplier_balances`). `paid_amount` يرتفع فقط عبر `supplier_payment_allocations` (Trigger). لذلك:
- قاعدة 2ب: الفاتورة تُنشأ بكامل قيمتها (مديونية). إن كان "المدفوع الآن" > 0 ⇒ `supplier_payments` + allocation على نفس الفاتورة + سطر `supplier_payment` سالب في رأس المال.
- قاعدة 3: `listOpenOldestFirst()` ثم توزيع المبلغ بالترتيب؛ ما يزيد عن المديونية يُرفض في الخدمة، والـ DB يرفضه كحاجز أخير (`OVERPAYMENT`).

### المتبقي عند كل عميل
`Σ remaining` من `v_repair_financials` مجمّعة بـ `customer_id` (`RepairRepository.outstandingByCustomer()`). الأسماء تُضاف من `parties` عبر الـ Service (لا JOIN بين موديولين).

---

## 3. استعلامات لوحة التحكم
(كلها مُنفَّذة في الـ repositories وتعمل في الاختبار؛ `RepairRepository.getStats()`, `ItemRepository.getStockStats()`… وسيجمعها `DashboardService` لاحقاً.)

```sql
-- 1) عدد القطع (مجموع الكميات) + عدد الأصناف
SELECT COALESCE(SUM(quantity),0) AS total_pieces, COUNT(*) AS distinct_items
FROM items WHERE deleted_at IS NULL;

-- 2) قيمة المخزون (الكمية × سعر الشراء)
SELECT COALESCE(SUM(quantity * purchase_price),0) AS inventory_value
FROM items WHERE deleted_at IS NULL;

-- 3) قطع نافدة
SELECT COUNT(*) FROM items WHERE deleted_at IS NULL AND quantity = 0;

-- 4) مخزون منخفض (لم ينفد بعد، وعند الحد الأدنى أو أقل)
SELECT COUNT(*) FROM items WHERE deleted_at IS NULL AND quantity > 0 AND quantity <= min_quantity;

-- 5) عدد الشاشات (قطع + موديلات)
SELECT COALESCE(SUM(i.quantity),0) AS screen_pieces, COUNT(*) AS screen_models
FROM items i JOIN categories c ON c.id = i.category_id
WHERE i.deleted_at IS NULL AND c.is_screen = 1;

-- 6) عدد عمليات الصيانة (+ حسب الحالة)
SELECT COUNT(*) FROM repairs WHERE deleted_at IS NULL;
SELECT status, COUNT(*) FROM repairs WHERE deleted_at IS NULL GROUP BY status;

-- 7) إجمالي المبيعات (الإجمالي النهائي بعد الخصم)
SELECT COALESCE(SUM(total),0) FROM repairs WHERE deleted_at IS NULL;

-- 8) أرباح العمليات بعد الخصم = الإجمالي النهائي − تكلفة الجملة للقطع
SELECT COALESCE(SUM(operation_profit),0) FROM v_repair_financials WHERE deleted_at IS NULL;

-- 9) رصيد الأرباح المحصّل فعلاً (بعد السحوبات والتحويلات)
SELECT COALESCE(SUM(amount),0) FROM profit_transactions;

-- 10) متبقي عند العملاء (+ لكل عميل)
SELECT COALESCE(SUM(remaining),0) FROM v_repair_financials WHERE deleted_at IS NULL;
SELECT customer_id, SUM(remaining) AS outstanding FROM v_repair_financials
WHERE deleted_at IS NULL GROUP BY customer_id HAVING SUM(remaining) > 0 ORDER BY outstanding DESC;

-- 11) مستحقات الموردين (+ لكل مورد)
SELECT COALESCE(SUM(b.outstanding),0) FROM v_supplier_balances b
JOIN suppliers s ON s.id = b.supplier_id WHERE s.deleted_at IS NULL;
SELECT s.name, b.total_purchases, b.total_paid, b.outstanding
FROM suppliers s JOIN v_supplier_balances b ON b.supplier_id = s.id WHERE s.deleted_at IS NULL;

-- 12) رأس المال الحالي
SELECT COALESCE(SUM(amount),0) FROM capital_transactions;

-- 13) تنبيهات المخزون (نافد / متبقي كذا + الاسم)
SELECT name, quantity, min_quantity, stock_status
FROM v_item_stock_status WHERE stock_status <> 'ok' ORDER BY quantity, name;
```

---

## 4. البحث عن القطع
- **`search_text`**: `normalizeSearch(الاسم + الشركة + النوع + الكود + كل الموديلات المتوافقة)` — حروف صغيرة، بلا تشكيل/تطويل، أ/إ/آ→ا، ى→ي، ة→ه، أرقام عربية→لاتينية، وحذف كل ما ليس حرفاً/رقماً. فـ `"A 12"` و`"a-12"` و`"a12"` كلها `a12`.
- **الاستعلام**: يُقسَّم إلى كلمات، كل كلمة تُطبَّع، والشرط **AND بأي ترتيب** (`samsung a13` يجد القطعة بغض النظر عن ترتيب الاسم والشركة).
- **المسار السريع**: إن توفر FTS5 مع `tokenize='trigram'` تُرسَل الكلمات ≥3 أحرف إلى `items_fts MATCH` (بحث substring)، والأقصر عبر `LIKE`. إن لم يتوفر فكل شيء عبر `LIKE '%…%'` — ونتيجة الطريقتين متطابقة (مُختبَر). لمحل صيانة (آلاف الأصناف) كلاهما فوري؛ FTS5 مجرد تحسين، وهو **migration اختياري** (`-- @requires: fts5-trigram`) يُتخطّى بلا خطأ ويُعاد المحاولة في التشغيل التالي.
- **الترتيب**: تطابق تام للاسم ثم يبدأ بـ ثم يحتوي ثم باقي الحقول، ثم `usage_count DESC` (يزيد تلقائياً مع كل `repair_usage`)، ثم الاسم.
- `ItemRepository.search({q, categoryId, inStockOnly, limit})` يطابق `GET /inventory/items/search?q=&category=&inStockOnly=&limit=`، ويُرجع `stockStatus` (`out|low|ok`) لتمييز اللون/التعطيل.
- يجب استدعاء `refreshSearchText()` عند تغيير الاسم/الشركة/النوع/الموديلات (الـ repository يفعل ذلك داخل `create/update/setCompatibleModels`)، و`rebuildAllSearchText()` بعد إعادة تسمية نوع أو بعد الاستيراد.

---

## 5. خريطة الملفات
```
backend/src/
  core/errors/index.ts                 AppError + mapSqliteError (يحوّل أخطاء القيود إلى رموز مفهومة)
  core/utils/{money,dates,search}.ts   قروش/ISO/تطبيع البحث
  core/database/
    keyManager.ts                      KeyManager + SafeStorageKeyProvider (النمط أ) + واجهة KeyProvider (للنمط ب لاحقاً) + FileKeyringStore
    connection.ts                      فتح DB مشفرة، PRAGMAs، فحص قدرات FTS5، rekey
    migrator.ts                        migrations مرقّمة + checksum + اختيارية + hook للنسخ الاحتياطي
    transaction.ts                     TransactionManager (BEGIN IMMEDIATE + savepoints) + assertInTransaction
    baseRepository.ts / coreRepositories.ts   أساس الـ repos، Settings، Sequences
  migrations/001…007_*.sql
  modules/{inventory,parties,devices,treasury}/{types.ts, *.repository.ts}
shared/types/{common,enums}.ts
tests/{schema_smoke.py, repo_smoke.ts, sqlite-shim.ts}
```
تسلسل الإقلاع (سيُكتب في `electron/main.ts` لاحقاً):
```ts
const { key } = keyManager.resolveForDatabase(fs.existsSync(dbPath));   // يُنشئ مفتاحاً جديداً فقط إن لم تكن هناك قاعدة
const app = openDatabase({ path: dbPath, key });
migrate({ db: app.db, dir: migrationsDir, capabilities: app.capabilities, logger,
          beforeMigrate: () => app.db.exec(`VACUUM INTO '${preMigrationBackupPath}'`) });
const tx = new TransactionManager(app.db);
```
**الحزم الجديدة لهذه الخطوة:** `better-sqlite3-multiple-ciphers`, `pino` (types فقط هنا)، و`typescript`, `@types/better-sqlite3`, `@types/node`.

---

## 6. التزام الـ Services بالحدود بين الموديولات
الـ repositories لا تتجاوز موديولها: لذلك الأرقام المركّبة (مثلاً رصيد عميل باسمه، أو "المستهدف − الموجود") تجمعها الـ Services: `devices` تعطي `getLedgerTarget()`، و`treasury` تعطي `sumByRef()`، والخدمة تقارن وتكتب. الاستثناء الوحيد هو **مفاتيح FK** بين الجداول (مثل `repairs.customer_id`) وهي على مستوى الـ schema فقط.

## 7. ما لم يُنفَّذ عمداً (يخص الخطوات التالية)
Services والقواعد المالية نفسها (2/3/5/6/7/8 كتسلسل عمليات)، Routes/Zod، النسخ الاحتياطي `.msbak`، المستورد، PIN (الـ PBKDF2 — الجدول جاهز: مفاتيح `pin_hash/pin_salt/pin_iterations` في `settings` وتُستثنى من `allPublic()`).

## 8. خريطة المستورد (للتأكد أن الـ Schema تستوعبه دون فقدان)
| القديم | الجديد |
|---|---|
| `compatible_models` نص بفواصل | `splitModels()` → `device_models` + `item_compatible_models` |
| `extra_json` للشاشات | `screen_type`, `has_frame` |
| `is_deleted` | `deleted_at` |
| أسعار REAL بالجنيه | `legacyPoundsToPiastres()` |
| `paid` واحد في الصيانة | `repair_payments` بدفعة واحدة (ملاحظة "مستورد") |
| `stock_movements` | تُستورد كما هي (reason يُطابَق)، ثم `rebuildAllSearchText()` |
| حالة مستلم → `in_repair`، ملغي → تجاهل/تنبيه | الترقيم من `sequences` يُضبط على أعلى رقم مستورد |
| الحركات المالية التاريخية | تُستورد كما هي (kind مطابق) أو كرصيد افتتاحي واحد — **قرار لاحق** |

---

## 9. الافتراضات
**تحتاج قرارك (A–D):**

- **A. معنى `parts_cost` القديم.** سمّيته `parts_total` وجعلته = مجموع (سعر البيع × الكمية) للقطع على العميل، لأن "تكلفة الجملة" محفوظة أصلاً في `repair_items.cost_at_time` (ولتجنّب لبس الاسمين). إن كان `parts_cost` في برنامجك القديم هو تكلفة الجملة فعلاً فالمستورد سيحسب `parts_total` من البنود بدلاً من نقله. هل المعنى الأول صحيح؟
- **B. سعر الشراء عند استلام مشتريات.** افترضتُ أن آخر سعر شراء يحلّ محل `items.purchase_price` (بدون متوسط مرجّح)، مع بقاء `cost_at_time` التاريخي سليماً. تنفيذه في Service الخطوة التالية. هل توافق، أم تريد متوسطاً مرجّحاً؟
- **C. "إجمالي المبيعات" و"متبقي عند العملاء".** يشملان كل العمليات غير المحذوفة بأي حالة (حتى "تحت الصيانة"). البديل: "تم التسليم" فقط. أيهما تريد؟
- **D. سداد المورد غير قابل للتعديل/الحذف** (ledger). إن أخطأت في دفعة تُصحَّح بحركة عكسية — لم أصمّمها الآن لأنها لم تُذكر في القواعد. هل أضيفها في خطوة الـ Services؟

**افتراضات تصميمية (سأمضي عليها ما لم تعترض):**
1. حالات الجهاز تُخزَّن كأكواد إنجليزية (`in_repair/ready/delivered`) والعربية في `shared/types/enums.ts` للعرض فقط.
2. المبالغ والتواريخ: `INTEGER` قروش، وISO بتوقيت UTC. التجميع الشهري والعرض بتوقيت `Africa/Cairo` (`localDateKey`).
3. جداول `STRICT` (تتطلب SQLite ≥ 3.37؛ متوفر في الإصدارات الحالية من better-sqlite3).
4. `brand` نص عادي لا جدول (الاقتراحات من `DISTINCT brand`). `device_models` فريد بالاسم المطبَّع، والشركة اختيارية.
5. المفتاح يُخزَّن في `config.json` تحت `keyring` (كتابة ذرّية + `config.json.bak`) بدل ملف جديد، لأن المسارات المعتمدة لم تتضمن ملف مفتاح. والبحث عن المفتاح الضائع: **إن وُجدت قاعدة وغاب المفتاح لا يُنشأ مفتاح جديد** (خطأ `KEY_MISSING`).
6. DPAPI مرتبط بمستخدم ويندوز: نقل مجلد `data` وحده إلى جهاز آخر لن يفتح. الاسترجاع هناك عبر ملف `.msbak` (له كلمة سر مستقلة).
7. الشركة والموديل: لا ربط بين `items.brand` و`device_models.brand`.
8. `repair_items` تُحذف فعلياً عند تعديل العملية (الأثر المخزني/المالي محفوظ في الـ ledgers). `repair_payments` قابلة للتعديل/الحذف الناعم (قاعدة 1 تتطلب ذلك).
9. `reverse_money` قد يجعل رصيد الأرباح سالباً إن كان صاحب المحل سحبها سابقاً؛ الـ Trigger يمنع فقط السحب/التحويل الزائدين، وسأعرض تحذيراً في الـ Service.
10. شراء من رأس المال (2أ) لا ينشئ `supplier_purchases`؛ يُسجَّل `stock_purchase` مرجعه حركة المخزون.
11. `searchClause`: الكلمات بمنطق AND بأي ترتيب؛ ولا يوجد ترتيب خاص "المتاح أولاً" (النافد يظهر معطّلاً بحسب الأقرب تطابقاً كما طلبت).

## 10. ما يجب اختباره على جهازك (لم أستطع هنا)
1. `npm i better-sqlite3-multiple-ciphers` ثم فتح قاعدة جديدة، إغلاقها، إعادة فتحها بنفس المفتاح، ومحاولة فتحها بمفتاح خاطئ (يجب `DB_KEY_INVALID`). أستخدم `PRAGMA cipher='sqlcipher'` ثم `PRAGMA key="x'<64 hex>'"` — هذه صيغة SQLite3 Multiple Ciphers؛ إن اختلف شيء في إصدارك فالتعديل محصور في `connection.ts`.
2. أن `probeCapabilities` يرى `fts5Trigram = true`، وإلا تعمل المسار البديل تلقائياً.
3. ملف الـ `.sql` يجب أن يُنسخ إلى الحزمة (electron-builder `extraResources`) ويُمرَّر مساره لـ `migrate({ dir })`.
4. WAL مع التشفير: متوقع يعمل، لكن النسخ الاحتياطي سيستخدم `VACUUM INTO` وليس نسخ الملف.
