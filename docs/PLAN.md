# خطة إكمال البرنامج (3 مسارات متوازية + دمج نهائي)

المشروع: مدير صيانة المتخصص (Electron + Express + SQLite مشفّر + React). الأقسام الجاهزة: **الصيانة**.
هذه الخطة تقسّم باقي الأقسام على 3 جلسات Claude مستقلة بحيث لا يلمس أحدها ملفات الآخر.

## التقسيم
| المسار | الأقسام | ملف الخطة |
|---|---|---|
| Claude 1 | المخزون (باك إند + واجهة) | `docs/plans/claude-1-inventory.md` |
| Claude 2 | العملاء + الموردين (باك إند + واجهة) | `docs/plans/claude-2-parties.md` |
| Claude 3 | رأس المال + الأرباح (باك إند + واجهة) | `docs/plans/claude-3-treasury.md` |
| الدمج (بعدهم) | الرئيسية + التقارير + الإعدادات | يُبنى بعد دمج الثلاثة |

## قواعد ملزمة لكل المسارات
1. **اقرأ أولاً:** `docs/STEP2_DESIGN.md` (قواعد الأعمال وقاعدة البيانات) ثم `docs/STEP3_API.md` و`docs/STEP4_FRONTEND.md`، وخذ قسم الصيانة (`modules/devices` في الباك إند والواجهة) **قالباً للنمط**: routes/controller/schema(zod)/service/repository، وفي الواجهة page + components + hooks + lib، المبالغ بالقروش (integers) دائماً، الواجهة عربية RTL.
2. **المسموح لك لمسه = ملفات مساركَ فقط** (مذكورة في ملف خطتك). أي ملف خارجها **ممنوع تعديله**.
3. **ملفات مجمّدة (لا تعدّلها):** `backend/src/container.ts`، `backend/src/app.ts`، `frontend/src/App.tsx`، `frontend/src/layouts/AppLayout.tsx`، `package.json` (الجذر والفرونت)، `shared/types/{enums,common,repairs}.ts`، `backend/src/core/**`، `backend/src/modules/devices/**`، `frontend/src/modules/devices/**`، `frontend/src/components/**`، `frontend/src/lib/**`، `backend/src/migrations/001..007`، `backend/src/dev/**`، `electron/**`، `.github/**`.
   - كل الـ routes والصفحات **متسجّلة مسبقاً** في الملفات المجمّدة (كعقود/Stubs). أنت فقط تستبدل الـ stub الخاص بك بالتنفيذ الحقيقي.
   - ممنوع إضافة مكتبات npm جديدة. استخدم الموجود (express, zod, react, react-router, lucide-react, axios... راجع package.json).
   - لو احتجت تعديل ملف مجمّد: **لا تعدّله**؛ اكتب الطلب في `docs/progress/<قسمك>.md` تحت عنوان "طلبات على ملفات مجمّدة" وأكمل بدونه قدر الإمكان.
4. **الأنواع المشتركة:** أنشئ ملف أنواع جديد خاص بك في `shared/types/` (مثل `parties.ts`). الواجهة تستورد منه عبر `@shared/types/...` كما في الصيانة.
5. **Migrations:** الجداول كلها موجودة أصلاً (001–007)، ومعظم الأقسام لن تحتاج migration. لو احتجت: استخدم **رقمك المحجوز فقط** ولا تعدّل ملفاً قديماً: المخزون `008_*.sql` — العملاء/الموردين `009_*.sql` — الخزنة `010_*.sql`. (migrator يقرأ `NNN_name.sql`.)
6. **العقود المجمّدة بين المسارات** (موجودة بالفعل في الكود؛ يجوز لصاحب الملف التوسعة لكن **ممنوع تغيير التوقيع**):
   - `InventoryService.receivePurchase({itemId, quantity, unitCost, purchaseId, note?}) → stockMovementId` (يستخدمه الموردون)
   - `InventoryService.getPartsForRepair / consumeForRepair / returnFromRepair / search / listCategories` (تستخدمها الصيانة)
   - `TreasuryService.postSupplierPayment({paymentId, amount, note?}) → id` (يستخدمه الموردون)
   - `TreasuryService.postStockPurchase({stockMovementId, amount, note?}) → id` (يستخدمه المخزون، قاعدة 2أ)
   - `TreasuryService.postRepairDelta / postedForRepair / balances` (تستخدمها الصيانة)
   - `CustomerService.resolve / getMany / searchIds` (تستخدمها الصيانة)
   - الثلاثة تعمل **داخل Transaction** يفتحها المستدعي (`tx.run(...)`) كما في `devices.service.ts`.
7. **الاختبارات:** أضف `tests/<قسمك>_smoke.ts` (يُشغَّل تلقائياً بواسطة `scripts/run-smoke.mjs`، لا تعدّل package.json) واختبار واجهة في `frontend/tests/<قسمك>.test.ts` لو فيه منطق في `lib`. شغّل `npm run typecheck` ثم الاختبارات قبل التسليم، والـ GitHub Actions بيفشل لو التايب تشيك فشل.
8. **ملف تقدمك:** `docs/progress/<قسمك>.md` (ما تم / ما لم يتم / قرارات / طلبات على ملفات مجمّدة). حدّثه في آخر كل جلسة.

## معايير الإنجاز لكل قسم (Definition of Done)
- باك إند كامل بالـ validation (zod) ورسائل خطأ عربية، وكل عمليات الكتابة داخل Transaction.
- واجهة كاملة: جدول + بحث/فلاتر + إضافة/تعديل/حذف (أو إلغاء) + رسائل نجاح/خطأ + حالات فارغة وتحميل، بنفس شكل الصيانة.
- `npm run typecheck` ينجح، واختبار القسم ينجح.
- لا كسر لقسم الصيانة (`devices_api_smoke.ts` و`repo_smoke.ts` ينجحان).

## صيغة التسليم (مهم)
سلّم **ملف zip واحد** يحتوي **فقط الملفات الجديدة والمعدّلة** بنفس مساراتها داخل المشروع (بدون node_modules ولا dist)، ومعه قائمة مختصرة بالملفات. المستخدم سينسخها فوق المشروع. لا تسلّم ملفاً خارج حدود مسارك.

## دمج المسارات (على المستخدم)
1. انسخ zip كل مسار فوق المشروع (Replace)، لن يحدث تعارض لأن الملفات منفصلة.
2. `git commit` + push ثم شغّل GitHub Actions وانتظر الـ exe.
3. ارجع للمشرف (المحادثة الأولى) لبناء الرئيسية والتقارير والإعدادات وتصليح أي ملاحظات.
