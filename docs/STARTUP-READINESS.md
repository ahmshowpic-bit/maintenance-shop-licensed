# Startup readiness: what makes the app look disconnected, and the fix

Written while 0.5.273's red toast is under investigation. **Not committed** until the
cause is confirmed by his `app.log`; the fix it describes is the one I will build if the
log shows a first-launch or background-work stall.

## The symptom and what it actually means

The red toast «تعذّر الاتصال بخدمة البرنامج المحلية. أعد تشغيل البرنامج.» comes from
`frontend/src/api/client.ts` (lines 57 and 70). It is the UI's fallback for **any** call to
the local API that failed without the server's JSON error envelope. Four different
conditions produce it:

1. the service is not listening (nothing on the port),
2. the connection is cut mid-request,
3. the server answers with a body that is not the `{success,error}` envelope,
4. the request hits the client's own timeout (`axios.create({ timeout: 20_000 })`).

So the toast is not a diagnosis. It is one of four causes, and the fix has to remove all
four, not just the first.

## What is already guaranteed (measured, not assumed)

Boot order in `electron/main.ts`: license gate → database + migrations → schema fill →
journal rebuild → `createApp()` with every route attached → `listen(0,'127.0.0.1')` →
**then** `createWindow()`. The window cannot open before the API is listening with its
routes attached, and a failure in any of that calls `fatal()`, which shows a blocking error
box naming the log file and quits. A toast with a usable window therefore means the API was
listening at least once; it does not mean the service never started.

The startup database work is also fast on shop-sized data. Measured on a real encrypted
schema-62 database with the packaged migration set (the same code path the installer runs):

| rows | db size | pre-migrate copy | migrate 62→65 | schema fill | journal rebuild | total |
| ---- | ------- | ---------------- | ------------- | ----------- | --------------- | ----- |
| 2,000 | 1.3 MB | 0 ms | 14 ms | 56 ms | 71 ms | 144 ms |
| 20,000 | 7.0 MB | 3 ms | 34 ms | 60 ms | 76 ms | 177 ms |
| 100,000 | 33.4 MB | 18 ms | 21 ms | 57 ms | 68 ms | 166 ms |

A 400 MB file copy takes 136 ms on this hardware. **Upgrade work is not what he is seeing,
and a progress screen for it would be a fix for a delay that does not exist.**

## What can still stall the first requests

`electron/syncHost.ts` runs the exchange in a worker thread, and falls back to running it
**in the main process** when the worker does not say `ready` within `readyTimeoutMs`
(default 20,000 ms — the same 20 s the client waits). The in-process engine opens the same
encrypted database and builds the section digests over every row, on the thread that also
serves the API. While that runs, the event loop is not answering anyone: every renderer
request in flight reaches 20 s and shows the toast.

That matches every observation we have: a fresh profile (the gate's packaged-app step, and
any new customer) has almost nothing to digest and never notices; his shop has years of rows
and notices immediately; and it looks like «the program cannot reach its own service» even
though the service is listening.

Log lines that confirm or rule it out (in `%APPDATA%\MaintenanceShop\app.log`):

- `sync worker ready` — the worker is fine; the exchange is off the main thread.
- `sync worker did not become ready; the engine will run in the main process` — the fallback
  happened, and this is the cause.
- `sync worker failed to start` — the worker could not load (a packaging or native-module
  problem), same consequence.
- `sync: sent …, acked …, received …` with a long gap to the previous line — how heavy the
  exchange is on his data.

## The fix, in the order it matters

**1. The client never shows a red toast for a request it can simply retry.**
`client.ts` gets a bounded retry for the *first* request after launch: on a network-class
failure (no response at all, or a timeout), retry with backoff (250 ms, 1 s, 3 s, 8 s) for
up to ~30 s before surfacing `NETWORK_ERROR`. The user sees the app's normal loading state,
not an error, while the program is still settling. Real server errors (`{error:{…}}`) are
never retried: they are answers.

**2. The exchange never competes with the API for the main thread.**
`syncHost` keeps the worker as the only place the engine runs. If the worker is not ready
within the timeout, the exchange is **deferred** (retried when the worker reports ready, and
on the next launch) instead of being taken over in the main process. A shop with a broken
worker loses one exchange, not its ability to open the program. The card already reports
that the exchange is off, so nothing becomes silent.

**3. The exchange starts after the window is interactive, not merely after `listen`.**
Today it is a `setTimeout` after `listen`; it becomes a wait on the window's first paint
(`did-finish-load` plus one idle turn), so the first queries are answered before any
background work begins.

**4. Anything the boot path must do in-process stays off the API thread's critical path.**
The digest build gets a hard budget; past it the exchange is abandoned for this launch and
reported, rather than blocking the app.

## What proves it

- **Before/after on the failure itself:** a harness test that starts the real API, then
  occupies the main thread with the in-process exchange against a large fixture database,
  and issues a dashboard request from a second process. Before the fix: the request times
  out and the client maps it to `NETWORK_ERROR` (the toast string is asserted). After: the
  request is answered within 2 s while the exchange runs, and the deferred exchange
  completes when the worker is ready.
- **Retry proof:** a test that holds the API closed for 3 s after the window's first request
  and asserts the client retries and renders data with no `NETWORK_ERROR` ever constructed.
- **No silent loss:** with the worker deliberately broken, the exchange is reported as off
  (the existing card state) and the next launch with a working worker sends everything,
  proven by the existing `two_device_convergence` and `offline_replay` suites.
- Both halves are shown: the failing run first, then the passing run, with the exact
  commands and the output in the release report.

## What it does not do

It does not change the sync protocol, the migrations, or any figure the program computes.
Every number still comes from the device's own tables, and nothing is repaired by hand.
