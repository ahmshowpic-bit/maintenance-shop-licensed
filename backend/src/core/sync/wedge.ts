/**
 * When is the sync worker wedged, and when may we replace it?
 *
 * On 1 Jan the engine stopped answering at 15:58 and stayed silent: the screens behind it (`/sync/conflicts`,
 * `/sync/review`, `/sync/attention`, `/sync/headline-mismatches`, and the export route) all waited on the one call, and
 * the only cure was closing the program from the tray. The watchdog we built on 31 Dec was measured from the last
 * message the engine said ANYWHERE - so an engine that keeps chattering (heartbeats, diagnostics) while one call never
 * settles looks alive for ever, and no restart ever happens.
 *
 * The clock that matters is the call's own: a call still unanswered after the grace is a wedge, whatever else the
 * engine is saying. These two predicates are pure so the rule can be proven without an Electron app.
 */
export function callExceededGrace(startedAt: number, now: number, graceMs: number): boolean {
  return now - startedAt >= graceMs;
}

/** A replacement is allowed while restarts remain. At the cap the caller must say so rather than keep a dead engine. */
export function restartAllowed(restarts: number, cap: number): boolean {
  return restarts < cap;
}
