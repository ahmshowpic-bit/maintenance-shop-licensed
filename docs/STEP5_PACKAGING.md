# الخطوة 5 — Electron والتغليف (ملف exe)

## البناء على ويندوز
1. ثبّت Node.js 22 من nodejs.org.
2. دبل كليك على `build-windows.bat` (يثبّت، يفحص، يبني).
3. الناتج في `release\`: مثبّت `MaintenanceShop-…-nsis.exe` ونسخة محمولة `…-portable.exe`.
بديل بلا تثبيت أدوات: ارفع المجلد إلى GitHub وشغّل workflow `build-windows` ثم نزّل الـ exe من Artifacts.

## تجربة بدون تغليف
`npm run install:all` ثم `npm start` (يفتح نافذة Electron).

## ما أُضيف
- `electron/main.ts`: قفل نسخة واحدة، مفتاح DPAPI (safeStorage)، قاعدة مشفرة + ترحيل مع نسخة احتياطية قبله، API على منفذ عشوائي بتوكن عشوائي، بروتوكول `app://shop` مع CSP، نافذة معزولة (sandbox).
- `electron/preload.ts`: يمرّر `window.shopRuntime` للواجهة.
- أول تشغيل يسأل: **تجربة** (مجلد `data-demo`) أو **فارغ** (مجلد `data`). لإعادة السؤال احذف `profile.json` من `%APPDATA%\MaintenanceShop`.
- البيانات والسجل: `%APPDATA%\MaintenanceShop\` (`app.log` للأخطاء).

## غير مُختبر (مهم)
هذه الخطوة كُتبت دون تشغيل: بيئتي بلا إنترنت فلم أستطع تثبيت Electron ولا بناء exe. لم يُجرَّب شيء منها فعلياً.
- أرقام إصدارات `electron` و`electron-builder` و`esbuild` في package.json تقديرية؛ إن رفضها npm عدّلها لأحدث إصدار.
- `better-sqlite3-multiple-ciphers` وحدة native: إن لم يجد بناءً جاهزاً لـ Electron سيحتاج Visual Studio Build Tools.
- الأيقونة مؤقتة. المثبّت غير موقّع (SmartScreen سيحذّر).
- شاشة المخزون ما زالت غير موجودة، فالنسخة الفارغة بلا قطع (الخطوة 6).
