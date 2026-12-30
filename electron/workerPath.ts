/**
 * Where each bundled worker is started from — one rule, in one place, because it decides what the worker can require.
 *
 * A worker inherits module resolution from the file it is started at: every package it requires must be reachable by
 * walking up from that file's directory. In the packaged app those two directories are not the same:
 *
 *   resources/app.asar/out            → node_modules is right above it (the whole dependency tree, inside the archive)
 *   resources/app.asar.unpacked/out   → only the packages asarUnpack lifted out (the native sqlite module)
 *
 *  - sync-worker requires the backend's whole runtime tree (firebase, express, zod, pino) plus that native package, so it
 *    must start from INSIDE app.asar. 0.5.230 rewrote this path to the unpacked copy, its first require threw
 *    «Cannot find module 'express'», and the sync engine never ran on any installed copy.
 *  - backup-worker requires only the native package, which is unpacked beside it, so it keeps starting from the unpacked
 *    copy — the arrangement that has been shipping and working.
 *
 * scripts/packaged-worker-proof.cjs imports this module (out/worker-path.cjs) and checks every top-level require of the
 * built workers against these exact locations, so a change here that breaks a worker fails the build instead of the shop.
 */
import path from 'node:path';

/** The sync engine: beside main.cjs, inside the archive. */
export function syncWorkerFile(dir: string, name: string): string {
  return path.join(dir, name);
}

/** The sync engine's process host: beside main.cjs, inside the archive, for the same reason as the worker. */
export function syncChildFile(dir: string, name: string): string {
  return path.join(dir, name);
}

/** The backup thread: the unpacked copy, beside the native module it needs. */
export function backupWorkerFile(dir: string, name: string): string {
  return path.join(dir, name).replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
}
