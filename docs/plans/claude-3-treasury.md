# مسار Claude 3 — رأس المال (/capital) والأرباح (/profits)

اقرأ أولاً `docs/PLAN.md` (القواعد الملزمة) ثم `docs/STEP2_DESIGN.md` (أقسام "رصيد رأس المال" و"رصيد الأرباح" وقاعدة 1 وقاعدة 6). أنت مسؤول عن القسمين **بالكامل: باك إند + واجهة**.

## الوضع الحالي
- الجداول موجودة (`capital_transactions`, `profit_transactions`)، **سجلات لا تُعدّل ولا تُحذف** (triggers)، والتصحيح = سطر جديد. الرصيد = مجموع السجل. `trg_pt_no_overdraw` يمنع سحب/تحويل أرباح أكبر من رصيدها.
- `treasury.repository.ts` فيه `append/balance/sumByRef/sumByKind/list`. `TreasuryService` فيه `postedForRepair/postRepairDelta/balances` (تستخدمها الصيانة) + `postSupplierPayment` و`postStockPurchase` (عقود جاهزة يستخدمها الموردون والمخزون؛ لا تغيّر توقيعها).
- Stubs جاهزة: `treasury.routes.ts` (Router فارغ، متسجّل على `/api/treasury`)، و`CapitalPage.tsx` و`ProfitsPage.tsx` (Stub).

## ملفاتك (المسموح لك فقط)
- `backend/src/modules/treasury/**`
- `shared/types/treasury.ts` (ملف جديد)
- `frontend/src/modules/treasury/**`، `frontend/src/api/treasury.ts` (جديد)
- `tests/treasury_smoke.ts`، `frontend/tests/treasury.test.ts`
- `backend/src/migrations/010_*.sql` (فقط لو لزم)
- `docs/progress/treasury.md`

## المطلوب — الباك إند (mounted at /api/treasury)
تقسيم المسارات: `/capital/...` و`/profits/...`.
- **رأس المال:** الرصيد الحالي، قائمة الحركات (فلتر نوع/تاريخ + ترقيم)، **إيداع** (deposit +)، **سحب** (withdraw −، ولا يتجاوز الرصيد إلا لو قررت السماح مع تحذير؛ وثّق القرار)، **ضبط الرصيد** (adjustment: الخدمة تحسب المطلوب − الحالي وتسجّل الفرق).
- **الأرباح:** الرصيد، قائمة الحركات، **سحب أرباح** (withdraw −)، **تحويل أرباح إلى رأس المال** (سطر `transfer_to_capital` سالب في الأرباح + سطر `profit_transfer` موجب في رأس المال، متصلين بالمراجع المسموحة في الـ CHECK، في Transaction واحدة)، تسوية (adjustment).
- رفض السحب/التحويل الأكبر من رصيد الأرباح برسالة عربية واضحة (قبل أن يصل لـ trigger).
- ملخص لوحة: رصيد رأس المال، رصيد الأرباح، إيداعات/سحوبات الشهر، أرباح الشهر (الشهر بتوقيت `Africa/Cairo` عبر `core/utils/dates` الموجود).
- كل حركة تُعرض مع **سببها بالعربي** (labels داخل مودولك، ومرجعها: صيانة DV-xxxx / دفعة مورد / ...). لاحظ أن `refType/refId` يربط الحركة بالمصدر.
- حافظ على: `postedForRepair/postRepairDelta/balances/postSupplierPayment/postStockPurchase` بنفس التوقيعات.

## المطلوب — الواجهة
- `CapitalPage`: بطاقات (الرصيد، إيداعات الشهر، سحوبات الشهر) + أزرار إيداع/سحب/ضبط الرصيد (حوارات) + جدول الحركات (تاريخ، النوع بالعربي، المبلغ بلون موجب/سالب، الملاحظة، المرجع) مع فلتر نوع وتاريخ وترقيم.
- `ProfitsPage`: بطاقات (رصيد الأرباح، أرباح الشهر) + أزرار سحب أرباح/تحويل لرأس المال + جدول الحركات بنفس الأسلوب.
- حوارات التأكيد تعرض الرصيد قبل/بعد. نفس شكل الصيانة والمبالغ بـ `MoneyInput`.

## الاختبار
`tests/treasury_smoke.ts`: إيداع/سحب/ضبط، رفض سحب أرباح أكبر من الرصيد، تحويل أرباح→رأس مال (الرصيدان يتغيران بالمبلغ نفسه وبإشارتين متعاكستين)، عدم تأثر قواعد الصيانة (`repo_smoke.ts` و`devices_api_smoke.ts` ينجحان).

## قبل التسليم
`npm run typecheck` + `node scripts/run-smoke.mjs` ينجحان، وحدّث `docs/progress/treasury.md`، ثم سلّم zip بالملفات الجديدة/المعدّلة فقط.
