# Release gate — Fix Manager

These are the rules a build must pass before the owner sees it. They exist because of a night
(29–30 December 2026) in which he received eight builds in six hours, one of them superseded
within the hour, two cancelled mid-flight, and one that failed typecheck after he had already
been told a version number. His words: «ثبت الاسكيل دي وجرب اختباراتك قبل ما تديني اجرب وكل
مرة تطلع خطأ».

They are fixed steps, not advice. Both repositories carry this file; keep the two copies identical.

## 1. One gate, and it runs in full

A build reaches the owner only when **all** of these pass in the same run, in this order:

| Step | Android (`build-android.yml`) | Windows (`build-windows.yml`) |
| --- | --- | --- |
| Typecheck | `npm run typecheck` | `npm run typecheck` and `npm run typecheck:electron` |
| Full test suite | `npm run test:sync` on the runner; `npm test` before handing over | `npm test` |
| A test for the change | a proof named in the commit message and listed in the gate | a `tests/*_smoke.ts` named in the commit message |

A step that is skipped is a gate that did not pass. `continue-on-error` on any of these is a bug.

## 2. The Android gate runs tsc

`npm run typecheck` covers the backend, the frontend and the Android tsconfig. It is a blocking
step in the Android workflow. It was added after 1.0.150 shipped a type annotation that the
Windows typecheck rejected minutes later: the two trees share most of their backend, so a type
error in one is usually a type error in both, and the platform that does not run tsc will be the
one that ships it.

## 3. Nothing cancelled or superseded is published

- A build that was cancelled, or that a newer version supersedes, is never published. Its release
  asset may exist on the tag; that is not permission to publish it.
- A lower version number never becomes visible to the owner. `scripts/store-guard.mjs` refuses a
  candidate that is not strictly newer than what the store already serves, and it runs before
  every publish.
- Two builds of the same version are one build: publish the artifact from the run that passed the
  gate, and say which run it came from.

## 4. A new test must be shown to fail without the fix

A test that has never failed proves nothing. For every proof added with a fix:

1. run it against the tree **before** the fix and record that it fails;
2. run it against the tree **after** the fix and record that it passes;
3. say both in the commit message or the report.

A proof that cannot be run before the fix (because the code it exercises does not exist yet) is
written so its assertion is about behaviour, and the report says which half was observed.

## 5. What the report says

Every published build reports, in this order: the version read out of the artifact fetched from
the public URL, the sha256 of that artifact, the gate's result by step, and the one line that
tells the owner what he will notice. Anything not verified is named as not verified.

## Publishing (both platforms, by hand)

1. Run the gate. Green, or stop.
2. `node scripts/store-guard.mjs --android X.Y.Z` / `--windows X.Y.Z`. Refuses a non-increasing version.
3. Download the artifact and read the version **out of it** — APK manifest, or the installer's
   `app.asar` — before publishing, and again from the public URL afterwards.
4. Publish, then report with the numbers from step 3.
