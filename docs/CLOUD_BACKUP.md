# النسخ الاحتياطي التلقائي على Google Drive (Windows)

- المجال: `drive.appdata` فقط (مجلد التطبيق المخفي appDataFolder). البرنامج مش بيشوف أي ملف تاني على Drive.
- الصيغة: نفس `.msbak` v1 (بدون تغيير). الاسم `pc-backup-YYYY-MM-DDTHH-MM-SS.msbak` (UTC) وخصائص: app=fixmanager, platform=pc, format=msbak-v1.
- مرة يوميًا فقط لو فيه تغييرات. فشل: إعادة محاولة بعد 15 ثم 30 دقيقة ثم كل ساعة، وإشعار فشل مرة واحدة في اليوم.
- الاحتفاظ: أحدث نسخة لكل يوم لآخر 7 أيام + أحدث نسخة لكل أسبوع للـ4 أسابيع اللي قبلها، بحد أقصى 40 ملف، ويحذف ملفات platform=pc فقط.
- الربط يفضل لحد زرار "فصل الحساب" (DELETE /api/settings/cloud-backup/connect). لو Google لغى الإذن: الحالة needs_reauth وبيطلب موافقة جديدة من غير فصل.
- الرمز (4 أرقام، أو عبارة 8-64 حرف اختيارية) والتوكن بيتخزنوا مشفّرين بـDPAPI في `<userData>/data/cloud.json` (خارج قاعدة البيانات وخارج أي نسخة احتياطية).

## الـAPI (للمدير فقط، لسه من غير واجهة)
GET `/api/settings/cloud-backup` الحالة · POST `/connect` `{passphrase?}` · POST `/run` · DELETE `/connect`

## الـClient secret (مش في الريبو)
يتقري وقت البناء بس من: (1) متغير البيئة `FIXMANAGER_GOOGLE_CLIENT_SECRET`، أو (2) ملف JSON خارج فولدر المشروع: `../fixmanager-secrets/google-oauth.json` بالشكل `{ "clientSecret": "..." }` (أو مساره في `FIXMANAGER_SECRETS_FILE`). على GitHub Actions: Secret باسم `GOOGLE_OAUTH_CLIENT_SECRET`. لو مش موجود البناء ينجح والنسخ على Drive يبقى معطّل.
الـClient ID (علني): 475119961159-fnbo20ek1i3i8k2pf45fc822m2emf747.apps.googleusercontent.com، مشروع fixmanager-516019.
ملحوظة: الـsecret بيدخل في main.cjs المبني (مشوّش) ولا يمكن إخفاؤه تمامًا في تطبيق Desktop، وGoogle بتعتبره غير سري لهذا النوع.
