/**
 * Electron main process (production entry point).
 *
 * Boot order: single-instance lock -> pick data profile -> DPAPI-sealed key -> encrypted DB + migrations
 *   -> local API on 127.0.0.1:<random port> guarded by a random session token -> app://shop protocol (serves frontend/dist)
 *   -> sandboxed window whose preload receives { apiBaseUrl, apiToken }.
 */
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net, Notification, powerMonitor, protocol, safeStorage, session, shell, Tray } from 'electron';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { Server } from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createApp } from '../backend/src/app';
import { SYNC_TICK_MS } from '../backend/src/modules/sync/sync.service';
import { configureSyncDiag } from '../backend/src/core/sync/diagnostics';
import { serializeLogExtra } from './logSerializer';
import { buildContainer } from '../backend/src/container';
import { openDatabase, type AppDatabase } from '../backend/src/core/database/connection';
import { FileKeyringStore, KeyManager, SafeStorageKeyProvider } from '../backend/src/core/database/keyManager';
import { applyPendingRestore, hasRestoreMarker, restoreMarker } from '../backend/src/core/database/restore';
import { ensureSchemaObjects } from '../backend/src/core/database/ensureSchema';
import { journalState, journalUpdateSelfTest, repairJournal } from '../backend/src/core/database/journalRepair';
import { migrate } from '../backend/src/core/database/migrator';
import { sessionTokenGuard } from '../backend/src/core/middleware/auth';
import { seedItems, seedRepairs } from '../backend/src/dev/seed';
import { LICENSE_PUBLIC_KEY } from '../backend/src/core/license/publicKey';
import { hasUsableLicense, LicenseService } from '../backend/src/core/license/licenseService';
import { licenseGuard } from '../backend/src/core/middleware/licenseGuard';
import { createLicenseRouter } from '../backend/src/modules/license/license.routes';
import { runActivation } from './activation';
import { compareVersions, parseVersion, pickUpdate, RELEASES_URL, type UpdateInfo } from './update-check';
import { downloadInstallerResumable } from './update-download';
import { copyFileToClipboard, MAX_REPORT_HTML, renderReportPdf, reportsDir, safeFileName, uniquePath } from './report-pdf';
import { MAX_LABEL_HTML, printLabelHtml, validLabelSize, type LabelPrinter } from './label-print';
import { FileLicenseStorage } from './license-storage';
import { readDeviceId, readHardwareFingerprint } from './machine-id';
import { GoogleDrive } from './gdrive';
import { loadFirestoreConfig } from '../backend/src/core/sync/firestoreConfig';
import { createSyncHost } from './syncHost';
import { backupWorkerFile, syncChildFile, syncWorkerFile } from './workerPath';
import { registerInstantSync } from '../backend/src/core/sync/instantSync';
import { NodeADb } from '../backend/src/core/database/adb-node';
import { resetJournalWindow, rotateAfterRestore } from '../backend/src/core/sync/instance';
import { sweepUnjournaled } from '../backend/src/core/sync/merge';
import { interruptBootstrapPublish } from '../backend/src/core/sync/protocol';
import { journalWindow } from '../backend/src/core/database/changeLog';
import { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, googleSecretNote } from './oauth-config';
import { CloudBackupService } from '../backend/src/modules/settings/cloudBackup.service';
import { closeNotice, keepAliveExpired, shouldFinishWorkFirst, trayLabel } from './backgroundMode';
import { packBackupOffThread, signatureOffThread } from './backupPack';

type Profile = 'real' | 'demo';

const APP_ORIGIN = 'app://shop';
/** The owner's site (updates and other programs). The page cannot choose the address: the «موقعنا» button only asks us to open THIS one. */
const WEBSITE_URL = 'https://ahmshowpic-bit.github.io/store/';
const PRODUCT = 'FixManager';
const TITLE = PRODUCT;      // fallback only: the window title shows the product name, then the shop name set in Settings (see page-title-updated below)
const DEMO_SUFFIX = ' — نسخة تجريبية';
const APP_ID = 'com.shop.maintenance';   // NEVER change: it identifies the installed app, so an update replaces the old install instead of installing a second copy
const WINDOW_ICON = (): string => path.join(app.getAppPath(), 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');   // title bar + taskbar

// The data folder keeps its ORIGINAL name although the program is now called FixManager: without this, Electron would look for
// %APPDATA%\FixManager and the shop would «lose» its database, license and settings (they live in %APPDATA%\MaintenanceShop).
app.setPath('userData', path.join(app.getPath('appData'), 'MaintenanceShop'));

// Windows groups the taskbar button / pinned icon by this id, so the app icon stays the same everywhere
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

// The app is 100% local (API on 127.0.0.1, UI served from app://shop, font bundled). By default Chromium first tries to auto-detect a
// proxy (WPAD / DNS lookups) before ANY request, even one to 127.0.0.1, and starts background network services. On a PC with no or
// poor internet every request then waits for those lookups to time out, which feels like a slow app. Switch all of that off.
app.commandLine.appendSwitch('no-proxy-server');
app.commandLine.appendSwitch('disable-background-networking');

// must run before app is ready
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let mainWindow: BrowserWindow | null = null;
let server: Server | null = null;
let database: AppDatabase | null = null;
let runtime: { apiBaseUrl: string; apiToken: string } | null = null;
let logFile = '';
/** The sync service of this run, so the quit path can stop its timer. Set where the service is created. */
let syncRef: { stopAutoRun(): void } | null = null;
/** Pushes the licence gate and the Drive-link truth into the sync engine; set once the engine exists. */
let pushSyncState: (() => void) | null = null;
/** the reports service, for «مقارنة الجهازين»: assigned with the container, read at call time */
let reportsRef: { dashboard(now: Date, month?: string): Promise<{ treasury: { monthProfit: number; capital: number }; stock: { inventoryValue: number }; repairs: { outstanding: number }; suppliers: { outstanding: number } }> } | null = null;
/** License quarantine hooks, filled in by startBackend once the staff/sync services exist: tamper evidence
 *  wipes the session keys reachable then (staff sessions, sync session); a license recovery may restore them.
 *  Quarantine detected at startup happens before either exists, so startBackend instead refuses to create
 *  a sync session or run the exchange while the license is quarantined. Shop data/backups are never touched. */
let wipeSessionKeys: (() => void) | null = null;
let resumeSessionKeys: (() => void) | null = null;
let booting = true;     // true until the main window exists: closing the activation window must not quit the app

/* ---- a window closed while a copy is running (see electron/backgroundMode.ts) ---- */
/** The cloud backup of this run: the tray path asks it whether a copy is running. */
let cloudRef: CloudBackupService | null = null;
let tray: Tray | null = null;
/** Set while a closed window keeps the program alive for a running copy. */
let keepAlive: { startedAt: number; timer: NodeJS.Timeout } | null = null;
/** True once the program is on its way out: a close after that is not deferred. */
let quitting = false;

function log(level: string, message: string, extra?: unknown): void {
  try {
    const details = extra ? ` ${JSON.stringify(serializeLogExtra(extra))}` : '';
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${level} ${message}${details}\n`);
  } catch { /* logging must never crash the app */ }
}

/** Real data is the default and nobody is asked. A previously saved profile.json is still honoured, so an install that
 *  already chose demo keeps its data; to try the demo set {"profile":"demo"} in that file. Demo and real data live in
 *  separate folders and never mix. */
function resolveProfile(): Profile {
  const file = path.join(app.getPath('userData'), 'profile.json');
  try {
    const p = (JSON.parse(fs.readFileSync(file, 'utf8')) as { profile?: string }).profile;
    if (p === 'real' || p === 'demo') return p;
  } catch { /* first run */ }

  const profile: Profile = 'real';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ profile }));
  return profile;
}

async function startBackend(profile: Profile, license: LicenseService): Promise<{ port: number; token: string }> {
  const dataDir = path.join(app.getPath('userData'), profile === 'demo' ? 'data-demo' : 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'shop.db');

  const store = new FileKeyringStore(path.join(dataDir, 'config.json'));
  // a backup restore staged in the previous run is applied NOW, before the keyring is read and the database opened
  const restored = applyPendingRestore({ dataDir, store });
  if (restored.applied) log('INFO', 'restored from backup', { previous: restored.preRestoreDb });
  else if (restored.error) log('ERROR', 'backup restore failed; the previous data was kept', { error: restored.error });
  const keys = new KeyManager(store, [new SafeStorageKeyProvider(safeStorage)]);
  const { key } = keys.resolveForDatabase(fs.existsSync(dbPath));

  database = openDatabase({ path: dbPath, key });
  const db = database;
  migrate({
    db: db.db, dir: path.join(__dirname, 'migrations'), capabilities: db.capabilities,
    beforeMigrate: () => {
      // safety copy before touching an existing database
      db.db.pragma('wal_checkpoint(TRUNCATE)');
      const dir = path.join(dataDir, 'backups');
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(dbPath, path.join(dir, `pre-migrate-${new Date().toISOString().replace(/[:.]/g, '-')}.db`));
    },
  });
  // a database that came from outside (e.g. an Android file with tables only) may lack views / triggers / indexes: fill in what is missing, never change what exists
  ensureSchemaObjects(db.db, path.join(__dirname, 'migrations'), db.capabilities, (level, msg, data) => log(level === 'info' ? 'INFO' : level === 'warn' ? 'WARN' : 'ERROR', msg, data));
  // The journal is what the exchange sends, and it can be silent on a database whose history this build did not write:
  // a missing sync_state row, or triggers that are not the ones this build ships. Rebuilt every start, before anything
  // reads or writes a row, and reported so the log proves it rather than assuming it. The state is read BEFORE the
  // repair and the window reset, because after them a silenced journal and a healthy one look identical.
  const journalBefore = journalState(db.db);
  const journal = repairJournal(db.db, path.join(__dirname, 'migrations'), db.capabilities);
  log(journal.failed.length ? 'WARN' : 'INFO', 'journal triggers reinstalled from the shipped migrations', {
    triggers: journal.triggers, stateRowCreated: journal.stateRowCreated, windowWasOpen: journal.windowWasOpen,
    before: journalBefore,
    ...(journal.failed.length ? { failed: journal.failed } : {}),
  });
  // a program closed in the middle of an exchange leaves the journal window open, which would silence every later change.
  // The heartbeat says when it was raised, so a stuck flag is reported with its age instead of silently disappearing.
  const openWindow = await journalWindow(new NodeADb(db.db)).catch(() => ({ applying: false, since: null as string | null }));
  await resetJournalWindow(new NodeADb(db.db));
  if (openWindow.applying) log('WARN', 'the journal was left paused by an earlier run; it is cleared and its window swept', openWindow);
  // Closing the window is not enough: rows recorded while it was open have no journal entry and would stay invisible to
  // sync for ever. The sweep journals them again, so a repair typed during a crashed exchange still reaches the phone.
  const swept = await sweepUnjournaled(new NodeADb(db.db)).catch(() => ({ journaled: 0, scanned: 0 }));
  if (swept.journaled) log('INFO', 'rows recorded during an interrupted apply were journaled again', swept);
  // A restore replaced this database with another machine's journal. Its sequence numbers start again and its instance id
  // is not this device's, so the queue would keep reading from a position that no longer exists and hide the new journal.
  if (hasRestoreMarker(dataDir)) {
    const fresh = await rotateAfterRestore(new NodeADb(db.db));
    fs.rmSync(restoreMarker(dataDir), { force: true });
    log('INFO', 'restore applied: the journal got a new identity', { instance: fresh });
  }
  // A count of triggers cannot tell an INSERT that gets through from an UPDATE that does not. This does the update on
  // this database, inside a transaction that is rolled back, and says in the log whether a journal row appeared.
  const probe = journalUpdateSelfTest(db.db);
  log(probe.recorded === 1 ? 'INFO' : 'WARN', 'journal self-test: an UPDATE on this database', {
    table: probe.table ?? 'none it could probe', recorded: probe.recorded,
    ...(probe.recorded === 1 ? {} : { meaning: 'an update on this device is NOT being recorded; the exchange cannot send it' }),
  });

  // Where each worker is started from, and why the two answers differ: electron/workerPath.ts owns that rule (and
  // scripts/packaged-worker-proof.cjs checks every worker's requires against it for every build).
  const gdrive = new GoogleDrive({
    clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET,
    openUrl: (url) => shell.openExternal(url),
    log: (m, e) => log('INFO', `gdrive ${m}`, e),
  });
  // portable backups need the database key (to wrap it with the owner's password) and the folder next to the data
  // automatic Google Drive backup. Its link (sealed with DPAPI) lives in its own file, so restoring a backup never replaces it.
  // Logs hold only step names and Google error codes: never tokens, the client secret or response bodies.
  // The sync recorder writes one capped file in the app's own data directory. Nothing leaves this machine.
  configureSyncDiag({ filePath: path.join(dataDir, 'sync-diagnostics.log') });
  /**
   * The exchange runs on its own thread (electron/sync-worker.ts). Everything the window does — a save, a screen asking
   * for the card — is a message to it, and nothing waits: a write commits locally and returns, a status read answers from
   * the last known truth if the worker is busy. That is the owner's own design: «خلي البرنامج يشتغل اوف لاين واول ما
   * العمليه تتحفظ يبعت للمزامنه في الخلفيه عشان البرنامج متجمدش».
   */
  const syncHost = createSyncHost({
    workerFile: syncWorkerFile(__dirname, 'sync-worker.cjs'),
    // When the thread cannot start the engine runs in its own process, never on this one: this thread answers the
    // window, and an exchange on it is what makes the program look disconnected.
    childFile: syncChildFile(__dirname, 'sync-child.cjs'),
    dbPath, key,
    allowed: license.status().state === 'active' && license.hasFeature('sync'),
    strictDrawer: true,
    // The Google grant belongs to this process (it owns the Drive link). The engine asks for a signed-in session when it
    // needs one; the id_token comes from the stored grant, with no prompt and no token kept here.
    idToken: async () => {
      const refresh = cloudRef?.storedRefreshToken() ?? null;
      if (!refresh) return null;
      try { return await gdrive.idTokenFromRefresh(refresh); } catch { return null; }
    },
    onExchangeSuccess: () => { try { cloudRef?.clearNeedsReauth(); } catch { /* ignore */ } },
    log: (level, message, extra) => log(level, `sync worker: ${message}`, extra),
    // Which host the engine ended up in, said once in the log: a fallback that nobody can see is how 0.5.230 stayed
    // invisible until the owner sent screenshots.
    onMode: (mode, reason) => log(mode === 'off' ? 'ERROR' : 'INFO', `sync engine host: ${mode}${reason ? ` (${reason})` : ''}`),
  });
  configureSyncDiag({ onEnabledChange: (enabled) => syncHost.setDiagnosticsEnabled(enabled) });
  // Every committed sync-worthy write reaches the engine: backend/src/app.ts already calls this after a successful
  // mutation, and here that call becomes one message to the worker's thread. Money and ordinary edits are the same to
  // the engine — it coalesces a burst and never runs two exchanges at once — so both paths nudge.
  registerInstantSync({ nudge: () => syncHost.nudge(), flush: () => syncHost.nudge(), stop: () => undefined, runs: () => 0 });
  /** The licence gate travels with every change of state: view-only, expired or quarantined never exchanges. */
  const pushSyncAllowed = (): void => { syncHost.setAllowed(license.status().state === 'active' && license.hasFeature('sync')); };
  /** The Drive link's truth, so a dead grant is one re-link on both cards. */
  const pushSyncGrant = (): void => { try { syncHost.setGrant({ linked: cloudRef?.storedRefreshToken() !== null, ...(cloudRef?.reauthState() ?? { needsReauth: false }) }); } catch { /* ignore */ } };
  pushSyncState = () => { pushSyncAllowed(); pushSyncGrant(); };
  const cloud = new CloudBackupService(db.db, {
    // the same Google consent signs the queue in: the id_token becomes a signed-in queue client, and from then on the
    // exchange and the listener use it instead of a password in the config
    onSignedIn: async (idToken: string) => {
      if (license.quarantined || !license.hasFeature('sync')) return;   // view-only / sync not in license: no sync session is created
      // The engine signs in on its own thread with this consent; nothing about the session stays in this process.
      syncHost.setQueueSession(idToken);
      pushSyncAllowed();
      pushSyncGrant();
      log('INFO', 'queue: the Google consent was handed to the sync engine');
    },
    // Dropping the Google link drops the queue session it created: otherwise the sync card keeps saying «المستمع شغال»
    // after he pressed «فصل الحساب», and the program keeps exchanging with an account he disconnected.
    onDisconnected: () => { syncHost.setQueueSession(null); pushSyncGrant(); },
    // The copy is packed on a worker thread, never on the one that serves the screens: quick_check plus writeBackup is
    // about half a second of synchronous work on his database, and a screen asking for a list must not wait behind it.
    packBackup: (job) => packBackupOffThread(job, backupWorkerFile(__dirname, 'backup-worker.cjs')),
    // The «did the data change» fingerprint is 279 ms of row walking on his shop, and it sits in front of every automatic
    // copy: it is read on the same worker, so the window is not held while it runs. A worker that cannot answer falls back
    // to reading it inline (the service does that itself), so the gate never fails open.
    dataSignature: () => signatureOffThread({ dbPath, key }, backupWorkerFile(__dirname, 'backup-worker.cjs')),
    dbPath, key, stateFile: path.join(dataDir, 'cloud-backup.json'),
    seal: {
      available: () => safeStorage.isEncryptionAvailable(),
      enc: (p) => safeStorage.encryptString(p).toString('base64'),
      dec: (x) => safeStorage.decryptString(Buffer.from(x, 'base64')),
    },
    drive: gdrive,
    log: (level, m, e) => log(level, m, e),
    onFailureNotice: (message) => { try { const w = mainWindow; if (!w || w.isDestroyed() || !w.isFocused() || w.isMinimized() || !w.isVisible()) new Notification({ title: PRODUCT, body: `تعذّر النسخ الاحتياطي إلى Google Drive: ${message}` }).show(); } catch { /* ignore */ } },
    // a backup the owner started (the button, or the first one right after linking) always reports back; the daily automatic one stays quiet unless it fails
    onNotice: (n) => { try { const w = mainWindow; if (!w || w.isDestroyed() || !w.isFocused() || w.isMinimized() || !w.isVisible()) new Notification({ title: PRODUCT, body: n.message }).show(); } catch { /* ignore */ } },
    // restoring an Android backup from the same Drive folder: the phone backup's key is sealed for THIS Windows user, and the
    // program restarts so the swap happens before the database opens (same path as a local backup).
    sealKey: (k) => keys.sealExisting(k),
    onRestoreStaged: () => { setTimeout(() => { app.relaunch(); app.quit(); }, 800); },
    // The running copy ended: a window that was closed for it quits now (backgroundMode.ts).
    onIdle: () => copyEnded(),
    migrationsDir: path.join(__dirname, 'migrations'),
    // backup entitlement: no automatic/manual cloud copy without it — except
    // the clock/quarantine view-only state, where saving the data is a rescue
    backupAllowed: () => license.hasFeature('backup') || license.status().state === 'clock',
  });
  log('INFO', `cloud backup: client secret ${GOOGLE_CLIENT_SECRET ? 'is in this build' : 'is MISSING from this build'}${googleSecretNote()}`);
  cloudRef = cloud;
  cloud.start();
  pushSyncAllowed();
  pushSyncGrant();
  // also try right after the PC wakes, unlocks, or the window comes to the front (tick() itself decides if a backup is due today)
  try { powerMonitor.on('resume', () => { void cloud.tick(); }); powerMonitor.on('unlock-screen', () => { void cloud.tick(); }); } catch { /* ignore */ }
  app.on('browser-window-focus', () => { void cloud.tick(); });
  // Drive is backup only; the exchange with the phone is Firestore, fenced per device identity
  // a dropped payment he says was real is recorded through the same path a typed payment takes, so the ledger follows it
  /**
   * The one account session, restored from the stored Google grant — the same grant Drive
   * backup uses, so the two can never diverge into «Drive connected, sync unlinked».
   * Called at startup, on every exchange tick while dead, and forced before pairing.
   * A truly dead grant marks the link needs-reauth so every card agrees on one re-link.
   */
  let restoreInFlight: Promise<boolean> | null = null;
  /**
   * The account session, from the stored Google grant — the same grant Drive backup uses, so the two can never diverge
   * into «Drive connected, sync unlinked». The engine does the sign-in on its own thread; this only proves the grant is
   * alive and hands over the id_token. A truly dead grant marks the link needs-reauth so both cards agree on one re-link.
   */
  const restoreQueueSession = (): Promise<boolean> => {
    restoreInFlight ??= (async (): Promise<boolean> => {
      try {
        if (license.quarantined || !license.hasFeature('sync')) return false;
        const refresh = cloud.storedRefreshToken();
        if (!refresh) return false;
        const idToken = await gdrive.idTokenFromRefresh(refresh);
        cloud.clearNeedsReauth();                 // the refresh worked: the grant is alive even if no id_token came back
        if (!idToken) return false;               // alive but no id_token this time: retry silently, never demand re-link
        if (!cloud.storedRefreshToken() || license.quarantined || !license.hasFeature('sync')) return false;
        syncHost.setQueueSession(idToken);
        pushSyncAllowed();
        pushSyncGrant();
        log('INFO', 'queue: the stored Google grant was handed to the sync engine, with no prompt');
        return true;
      } catch (e) {
        const detail = String((e as { code?: unknown })?.code ?? (e as Error)?.message ?? e);
        if (/invalid_grant/.test(detail)) cloud.markNeedsReauth(); // invalid_client is app config, never the owner's session
        log('WARN', 'queue: session restore failed; will retry automatically', { detail: detail.slice(0, 120) });
        return false;
      } finally { restoreInFlight = null; }
    })();
    return restoreInFlight;
  };
  const sync = syncHost.service;          // every call on it travels to the engine's own thread
  syncRef = { stopAutoRun: () => syncHost.dispose() };   // the quit path stops the engine's thread
  const apiErrorLogger = { error: (o: unknown, m?: string): void => log('ERROR', String(m ?? 'api error'), o) };
  const c = buildContainer({ db: db.db, capabilities: db.capabilities, strictDrawer: true, cloud, sync, logger: apiErrorLogger, hasFeature: (f) => license.hasFeature(f), backup: {
      dbPath, dir: path.join(dataDir, 'backups'), key, migrationsDir: path.join(__dirname, 'migrations'),
      // The local copy is packed on the same worker as the Drive one: folding the log, verifying the database and writing
      // 77 MB are the same work, and none of it belongs on the thread that serves the screens.
      packBackup: (job) => packBackupOffThread(job, backupWorkerFile(__dirname, 'backup-worker.cjs')),
      sealKey: (k) => keys.sealExisting(k),
      onRestoreStaged: () => { setTimeout(() => { app.relaunch(); app.quit(); }, 800); },   // restart: the swap happens before the database opens
    },
  });
  reportsRef = c.services.reports as unknown as typeof reportsRef;
  // From here the session keys are reachable: license tamper evidence wipes them, recovery restores the sync one.
  wipeSessionKeys = () => { c.services.staff.clearSessions(); sync.wipeSessionKeys(); };
  resumeSessionKeys = () => { sync.allowSessionRestore(); void restoreQueueSession(); };
  if (license.quarantined) wipeSessionKeys();
  /**
   * The queue comes back by itself after a restart.
   *
   * He gave one consent, and it is the permission: the Google link is stored (sealed), the grant carried `openid`, so a
   * refresh grant mints a fresh id_token with no browser and no prompt. Before this, the queue session lived only in memory
   * and was created only when he pressed the link, so every later launch ran with the queue silently off.
   */
  void restoreQueueSession();
  if (profile === 'demo' && (db.db.prepare('SELECT COUNT(*) n FROM items').get() as { n: number }).n === 0) {
    seedItems(c, db.db, db.capabilities);
    seedRepairs(c);
  }

  const token = crypto.randomBytes(32).toString('hex');
  const api = createApp({
    routers: { ...c.routers, '/license': createLicenseRouter(license) }, corsOrigins: [APP_ORIGIN], guards: [sessionTokenGuard(token), licenseGuard(license)],
    logger: apiErrorLogger,
  });

  return new Promise((resolve, reject) => {
    const s = api.listen(0, '127.0.0.1', () => {
      server = s; resolve({ port: (s.address() as AddressInfo).port, token });
      log('INFO', `sync: ${journalState(db.db)}`);
      // Ahmed's rule: the exchange happens when the program opens — nothing after a save, no button, no timer.
      // It waits for the window's first paint and one idle turn, not for a fixed delay: the first thing the owner sees
      // must be answered before any background work starts, whatever the machine's speed.
      if (!license.quarantined && license.hasFeature('sync')) {
        const startExchange = (): void => {
          void sync.run()
            .then((r) => {
              // The state and the gate ride on the same line: a run that returned early (not allowed, quota quiet) used to
              // look exactly like a healthy no-op, and that is how four hours went missing tonight.
              log('INFO', `sync: sent ${r.sent}, acked ${r.acknowledged}, received ${r.received}, questions ${r.questions}, pending ${r.pending} | state=${r.state ?? '?'} gate=${r.gate ?? '?'}`);
              // One line per pass: who the server thinks this device is, and the two numbers the change rule compares.
              // Without it a log file cannot tell an identity refusal from a generation one, which cost two hours tonight.
              if (r.identity) {
                const i = r.identity;
                log('INFO', `sync: identity ${i.branch} | control gen=${i.controlGeneration ?? '?'} inst=${i.controlInstance} uid=${i.controlUid} | this gen=${i.deviceGeneration} inst=${i.deviceInstance} uid=${i.deviceUid} | phone=${i.phoneState} | fails=${i.failing.length ? i.failing.join(',') : 'none'}`);
              }
              // One line per refused document, naming every condition of the rule that refused it, in the rule's order.
              for (const f of r.refusals ?? []) log('WARN', `sync: refused ${f.tbl}#${f.rowId} — ${f.conditions.length ? f.conditions.join(', ') : 'no condition in this list explains it'}`);
            })
            .catch((e) => log('WARN', `sync: ${(e as Error).message}`));   // offline is not an error the owner must see
          // …and again every five seconds while the program is open: a change made here reaches the phone without closing
          // and reopening, and the phone's reaches this screen. `run()` never overlaps itself, and the same tick is what
          // retries a dropped connection by itself.
          sync.startAutoRun(SYNC_TICK_MS);
          // Every pass now says who it thinks it is - not just the one at launch. The engine runs in the worker, whose
          // words never reach this file, so the service keeps the line and this reads it: printed when it changes, not
          // every ten seconds, so a log stays readable and a change is still the first thing you see.
          let lastIdentity = '';
          const identityTimer = setInterval(() => {
            try {
              const line = sync.identityLine();
              if (!line || line === lastIdentity) return;
              lastIdentity = line;
              log('INFO', `sync: ${line}`);
            } catch { /* the card and the exchange do not depend on a log line */ }
          }, 5_000);
          identityTimer.unref?.();
          // So his own app.log answers "how often does it ask?" without reading a constant: one line, at the moment the
          // tick is armed, naming the interval that is actually running.
          log('INFO', `sync: tick every ${Math.round(SYNC_TICK_MS / 1000)}s while the program is open`);
        };
        waitForWindowIdle(startExchange, 30_000);
      }
    });
    s.on('error', reject);
  });
}

/** What is waiting for the window's first paint: the exchange starts after it, or after the fallback delay. */
let pendingWindowIdle: (() => void) | null = null;
/**
 * Run `fn` once the window has painted and the event loop has gone quiet, or after `fallbackMs` if it never does.
 * Used for the start-of-session exchange: the screen's first queries must never queue behind background work.
 */
function waitForWindowIdle(fn: () => void, fallbackMs: number): void {
  let done = false;
  const run = (): void => { if (done) return; done = true; pendingWindowIdle = null; fn(); };
  pendingWindowIdle = run;
  const t = setTimeout(run, fallbackMs); t.unref?.();
}
/** Called by the window when its page has finished loading. */
function windowIsIdle(): void {
  const run = pendingWindowIdle;
  if (!run) return;
  setTimeout(run, 250);      // one turn after the paint, so the first queries are already on their way
}

function registerProtocol(port: number): void {
  const root = path.join(app.getAppPath(), 'frontend', 'dist');
  const csp = [
    `default-src 'self'`, `script-src 'self'`, `style-src 'self' 'unsafe-inline'`, `img-src 'self' data:`,
    `font-src 'self' data:`, `connect-src http://127.0.0.1:${port}`, `object-src 'none'`, `base-uri 'none'`,
    `form-action 'none'`, `frame-ancestors 'none'`,
  ].join('; ');

  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    if (url.host !== 'shop') return new Response('Not found', { status: 404 });
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const full = path.normalize(path.join(root, rel));
    if (!full.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 });   // path traversal
    try {
      const res = await net.fetch(pathToFileURL(full).toString());
      const headers = new Headers(res.headers);
      headers.set('Content-Security-Policy', csp);
      return new Response(res.body, { status: res.status, headers });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

/**
 * Open a WhatsApp chat with the message already typed (the owner presses send himself). If the WhatsApp desktop app is installed
 * (Windows has a handler for whatsapp://) it opens there; otherwise, or if that fails, WhatsApp Web in the default browser,
 * which goes straight to the chat when the owner is logged in there. Whether a browser tab with WhatsApp Web is already open
 * cannot be known (browsers do not tell other programs), so the web route is simply the fallback.
 */
async function openWhatsAppChat(phone: string | null, text: string): Promise<'app' | 'web'> {
  const query = phone ? `phone=${phone}&text=${encodeURIComponent(text)}` : `text=${encodeURIComponent(text)}`;   // no number: WhatsApp lets the owner pick the chat
  let installed = false;
  try { installed = app.getApplicationNameForProtocol('whatsapp://').trim() !== ''; } catch { /* treat as not installed */ }
  if (installed) {
    try { await shell.openExternal(`whatsapp://send?${query}`); return 'app'; } catch { /* fall back to the web */ }
  }
  await shell.openExternal(phone ? `https://web.whatsapp.com/send?${query}` : `https://wa.me/?${query}`);
  return 'web';
}

/** One HEAD request with Node's own TLS stack (independent of Chromium's network switches); resolves the server's Date header. */
function headDate(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'HEAD', timeout: 7000, headers: { 'user-agent': 'Mozilla/5.0' } }, (res) => {
      res.resume();
      const t = Date.parse(String(res.headers.date ?? ''));
      Number.isFinite(t) ? resolve(t) : reject(new Error(`no Date header (HTTP ${res.statusCode})`));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

/**
 * The time according to well-known HTTPS sites (their Date header), or null when offline. Used only to tell a wrong marker from a wrong
 * clock (LicenseService.recoverClock). Node's https is tried first, Chromium's net as a second route; every server that answers must
 * agree with the others, so one odd answer cannot decide. Each attempt is written to the app log, so a failure can be diagnosed.
 */
async function fetchTrustedTime(): Promise<number | null> {
  const hosts = ['https://www.microsoft.com', 'https://www.google.com', 'https://www.cloudflare.com'];
  const answers = await Promise.all(hosts.map(async (h) => {
    try { return await headDate(h); } catch (e1) {
      try {
        const res = await net.fetch(h, { method: 'HEAD', signal: AbortSignal.timeout(7000) });
        const t = Date.parse(res.headers.get('date') ?? '');
        if (Number.isFinite(t)) return t;
        log('WARN', `clock check: ${h} sent no Date header`);
      } catch (e2) { log('WARN', `clock check: ${h} unreachable (${String((e1 as Error).message)} / ${String((e2 as Error).message)})`); }
      return null;
    }
  }));
  const ok = answers.filter((t): t is number => t !== null);
  if (ok.length === 0) return null;
  if (Math.max(...ok) - Math.min(...ok) > 5 * 60_000) { log('WARN', 'clock check: servers disagree', ok); return null; }
  return ok[0] ?? null;
}

/** Update check: asks the public store repo for the newest `repair-v…` release (at most once every 6 hours, 8 s timeout). Offline or any error = no notice, silently. */
let lastUpdate: UpdateInfo | null = null;
let lastUpdateCheck = 0;
let restoring: Promise<void> | null = null;
async function checkForUpdate(): Promise<UpdateInfo | null> {
  await (restoring ??= restorePendingUpdate());   // a download finished in an earlier run must not be forgotten (nor depend on the network)
  if (Date.now() - lastUpdateCheck < 6 * 3_600_000) return lastUpdate;
  try {
    const res = await net.fetch(RELEASES_URL, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'AhmedPro-Repair' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return lastUpdate;
    const found = pickUpdate(await res.json(), app.getVersion());
    lastUpdate = found;
    lastUpdateCheck = Date.now();
    if (!found) clearPendingUpdate();   // we are up to date (the update was installed): forget the old download
  } catch { /* offline: try again next time (a restored pending update keeps showing) */ }
  return lastUpdate;
}


/**
 * A finished download is remembered on disk (userData/update-pending.json + the checked installer in temp), so closing the app before installing
 * does not lose it: next launch the update notice comes back as «ready to install», even offline. It is forgotten once the app is on that version.
 */
const pendingFile = (): string => path.join(app.getPath('userData'), 'update-pending.json');
const pendingDir = (): string => path.join(app.getPath('temp'), 'AhmedPro-update');
function clearPendingUpdate(): void {
  try { fs.rmSync(pendingFile(), { force: true }); fs.rmSync(pendingDir(), { recursive: true, force: true }); } catch { /* best effort */ }
  readyInstaller = null;
}
function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (c) => h.update(c)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}
async function restorePendingUpdate(): Promise<void> {
  try {
    if (!fs.existsSync(pendingFile())) return;
    const saved = JSON.parse(fs.readFileSync(pendingFile(), 'utf8')) as { update?: UpdateInfo; file?: string };
    const u = saved.update, file = saved.file;
    const cur = parseVersion(app.getVersion()), ver = u ? parseVersion(u.version) : null;
    if (!u || !u.installer || !file || !cur || !ver || compareVersions(ver, cur) <= 0) { clearPendingUpdate(); return; }   // installed already (or garbage)
    if (path.dirname(path.resolve(file)) !== path.resolve(pendingDir()) || !fs.existsSync(file) || fs.statSync(file).size !== u.installer.size) { clearPendingUpdate(); return; }
    if (u.installer.sha256 && (await hashFile(file)) !== u.installer.sha256) { clearPendingUpdate(); return; }
    lastUpdate = u;
    readyInstaller = { file, version: u.version };
  } catch (e) { log('WARN', 'update: could not restore the downloaded update', e); }
}

/**
 * In-app update, two steps so the page can keep working while it downloads:
 *  1) downloadUpdate: fetches the installer found by the last check (never an address from the page) in the background and checks its size and SHA-256;
 *  2) applyUpdate: only when the user says so, runs it (its small progress window shows, no clicks needed) and quits so it can replace the files and start the new version by itself (same flags electron-updater uses).
 * The shop's data lives in AppData and is untouched. downloadUpdate returns false when anything fails, and the page falls back to the browser download.
 */
let downloading = false;
let readyInstaller: { file: string; version: string } | null = null;
async function downloadUpdate(onProgress: (pct: number) => void): Promise<boolean> {
  const info = lastUpdate?.installer;
  if (!lastUpdate || !info) return false;
  if (readyInstaller?.version === lastUpdate.version && fs.existsSync(readyInstaller.file)) return true;   // already downloaded
  if (downloading) return false;
  downloading = true;
  readyInstaller = null;
  try {
    const dir = path.join(app.getPath('temp'), 'AhmedPro-update');
    fs.mkdirSync(dir, { recursive: true });   // never wiped: a .part from an earlier attempt resumes
    const file = path.join(dir, `AhmedPro-Repair-Setup-${lastUpdate.version}.exe`);
    // Main-process download: continues while the window is minimized/backgrounded; Range-resumes after drops.
    await downloadInstallerResumable({ url: info.url, file, size: info.size, sha256: info.sha256, fetchFn: (u, init) => net.fetch(u, init), onProgress });
    readyInstaller = { file, version: lastUpdate.version };
    try { fs.writeFileSync(pendingFile(), JSON.stringify({ update: lastUpdate, file })); } catch (e) { log('WARN', 'update: could not remember the download', e); }
    return true;
  } catch (e) {
    log('WARN', 'update: download failed', e);
    return false;
  } finally {
    downloading = false;
  }
}

/** Runs the installer that downloadUpdate already checked, then quits so it can replace the app. */
function applyUpdate(): boolean {
  if (!readyInstaller || readyInstaller.version !== lastUpdate?.version || !fs.existsSync(readyInstaller.file)) return false;
  try {
    const child = spawn(readyInstaller.file, ['--updated', '--force-run'], { detached: true, stdio: 'ignore' });
    child.on('error', (e) => { log('WARN', 'update: installer did not start', e); });
    child.unref();
    setTimeout(() => app.quit(), 600);
    return true;
  } catch (e) {
    log('WARN', 'update: installer failed to start', e);
    return false;
  }
}

function createWindow(profile: Profile, license: LicenseService): void {
  const title = profile === 'demo' ? `${TITLE}${DEMO_SUFFIX}` : TITLE;
  const win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 1024, minHeight: 640, show: false, title,
    backgroundColor: '#f4f6fb', autoHideMenuBar: true, icon: WINDOW_ICON(),
    webPreferences: {
        backgroundThrottling: false, // sync continues while minimized
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
      devTools: !app.isPackaged, spellcheck: false,
    },
  });
  mainWindow = win;
  win.on('closed', () => { mainWindow = null; });
  // A copy that was started finishes even if the window is closed: the program stays in the tray with the copy's stage on
  // it, and quits by itself when the copy ends (backgroundMode.ts). With nothing running the window closes the program,
  // exactly as it always did.
  win.on('close', (e) => {
    if (shouldFinishWorkFirst({ busy: cloudRef?.isBusy() === true, quitting })) { e.preventDefault(); finishWorkThenQuit(); }
  });
  // the page sets document.title to the shop name; we show it in the title bar and keep the demo marker
  win.on('page-title-updated', (e, t) => {
    e.preventDefault();
    const shop = t.trim();
    const name = shop && shop !== PRODUCT ? `${PRODUCT} — ${shop}` : PRODUCT;
    win.setTitle(profile === 'demo' ? `${name}${DEMO_SUFFIX}` : name);
  });
  win.once('ready-to-show', () => win.show());
  // no new windows, with one exception: a WhatsApp chat link (the «send to customer» buttons; exactly these two hosts) is handed to the system, which opens WhatsApp
  win.webContents.setWindowOpenHandler(({ url }) => {
    if ((url.startsWith('https://web.whatsapp.com/send?') || url.startsWith('https://wa.me/')) && license.hasFeature('whatsapp')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`${APP_ORIGIN}/`)) e.preventDefault(); });
  // The first automatic cloud check starts from the window's own signal, never from a blind timer at launch: it is armed
  // here and fires no earlier than a minute into the run (CloudBackupService.windowReady). The minute interval still runs
  // on its own, so a start into the tray without a window keeps its copy.
  win.webContents.once('did-finish-load', () => { try { cloudRef?.windowReady(); } catch { /* the interval still fires */ } });
  void win.loadURL(`${APP_ORIGIN}/index.html`);
}

/** The tray tooltip: the copy's stage and percentage, the same words the card uses. */
function trayTooltip(): string { return `${PRODUCT} — ${trayLabel(cloudRef?.status().progress ?? null)}`; }

function showWindow(): void {
  cancelKeepAlive();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show(); mainWindow.focus();
}

function showTray(): void {
  if (tray) return;
  try {
    const icon = nativeImage.createFromPath(WINDOW_ICON());
    tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
    tray.setToolTip(trayTooltip());
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'افتح FixManager', click: () => showWindow() },
      { type: 'separator' },
      // Nothing is lost by leaving now: the packed copy and the Drive session are on disk, and the next launch finishes
      // the upload from the byte Google holds.
      { label: 'إغلاق الآن', click: () => quitApp() },
    ]));
    tray.on('double-click', () => showWindow());
  } catch (e) { log('WARN', 'tray: could not be created', { detail: String((e as Error)?.message ?? 'unknown') }); }
}
function hideTray(): void { try { tray?.destroy(); } catch { /* ignore */ } tray = null; }
function cancelKeepAlive(): void { if (keepAlive) { clearInterval(keepAlive.timer); keepAlive = null; } hideTray(); }
function quitApp(): void { quitting = true; cancelKeepAlive(); app.quit(); }

/**
 * The window was closed while a copy is running: hide it, put the copy on a tray icon and quit by itself when the copy ends.
 * Bounded by KEEPALIVE_MAX_MS so a copy stuck on a dead line cannot keep the program running forever.
 */
function finishWorkThenQuit(): void {
  if (keepAlive) return;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  showTray();
  try { new Notification({ title: PRODUCT, body: closeNotice() }).show(); } catch { /* a notification is never required */ }
  const startedAt = Date.now();
  const timer = setInterval(() => {
    if (tray) tray.setToolTip(trayTooltip());
    const busy = cloudRef?.isBusy() === true;
    if (!busy || keepAliveExpired(startedAt, Date.now())) {
      log('INFO', busy ? 'close: keep-alive expired, quitting (the copy resumes on the next launch)' : 'close: the copy ended, quitting');
      quitApp();
    }
  }, 5_000);
  timer.unref?.();
  keepAlive = { startedAt, timer };
  log('INFO', 'close: window closed while a copy runs; staying in the tray until it ends');
}

/** A running copy ended (cloud.onIdle): a window closed for it quits now, after the notice has been read. */
function copyEnded(): void {
  if (!keepAlive) return;
  setTimeout(() => { if (keepAlive) quitApp(); }, 1_500);
}

function fatal(message: string, err: unknown): void {
  log('FATAL', message, err);
  dialog.showErrorBox(TITLE, `${message}\n\nأعد تشغيل البرنامج. إذا تكرر الخطأ، تواصل مع الدعم وأرسل ملف سجل الأخطاء:\n${logFile}`);
  app.exit(1);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();                                                     // two instances would fight over one SQLite file
} else {
  // A snapshot staging pass covers every row of the shop: it is done in pages, and closing the program stops it at the
  // next page instead of waiting for the whole shop to be written. A half-done stage is discarded on the next publish.
  app.on('before-quit', () => { quitting = true; interruptBootstrapPublish(); });
  app.on('second-instance', () => {
    // a second launch is him asking for the window back: leave the tray and the waiting-to-quit state
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
    cancelKeepAlive();
  });

  app.whenReady().then(async () => {
    // The diagnostics export names the build it came from, so a file he hands to someone else can be traced back.
    process.env.APP_VERSION = app.getVersion();
    logFile = path.join(app.getPath('userData'), 'app.log');
    Menu.setApplicationMenu(null);
    session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    await session.defaultSession.setProxy({ mode: 'direct' });       // belt and braces with --no-proxy-server: never look for a proxy

    // License gate: runs BEFORE any data is touched. A PC without a valid license never gets as far as opening the database.
    // An expired license still opens the app, in read-only mode (enforced by licenseGuard on the API).
    let license: LicenseService;
    try {
      const hardwareId = readHardwareFingerprint();
      if (!hardwareId) log('WARN', 'license: no genuine hardware serials read; lifetime licenses cannot activate on this PC');
      license = new LicenseService({
        deviceId: readDeviceId(), hardwareId, storage: new FileLicenseStorage(app.getPath('userData'), safeStorage), pub: LICENSE_PUBLIC_KEY,
        onQuarantine: () => { log('WARN', 'license: tamper evidence, license quarantined, view-only'); wipeSessionKeys?.(); },
        onRecover: () => { log('INFO', 'license: recovered from quarantine'); resumeSessionKeys?.(); },
      });
    } catch (e) { return fatal('تعذّر تهيئة نظام التفعيل.', e); }
    if (!hasUsableLicense(license.refresh())) {
      const activated = await runActivation(license, TITLE);
      if (!activated) { app.quit(); return; }
    }

    let profile: Profile;
    try { profile = resolveProfile(); } catch (e) { return fatal('تعذّر تحديد وضع التشغيل.', e); }

    try {
      const { port, token } = await startBackend(profile, license);
      runtime = { apiBaseUrl: `http://127.0.0.1:${port}/api`, apiToken: token };
      registerProtocol(port);
    } catch (e) {
      return fatal('تعذّر تشغيل قاعدة البيانات أو الخادم المحلي.', e);
    }

    // the preload asks synchronously; only our own page may receive the token
    ipcMain.on('shop:runtime', (event) => {
      event.returnValue = event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`) ? runtime : null;
    });
    // WhatsApp links are built HERE from a validated number + text: the page can never make the system open an arbitrary address
    ipcMain.handle('shop:whatsapp', async (event, phone: unknown, text: unknown) => {
      if (!event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`)) throw new Error('مرفوض');
      if (!license.hasFeature('whatsapp')) throw new Error('ميزة واتساب غير مشمولة في ترخيصك الحالي. رقِّ اشتراكك لتفعيلها بالتواصل مع الدعم.');
      if (typeof phone !== 'string' || !/^[1-9]\d{9,14}$/.test(phone)) throw new Error('رقم هاتف غير صالح');
      if (typeof text !== 'string' || text.length > 2000) throw new Error('نص الرسالة غير صالح');
      return openWhatsAppChat(phone, text);
    });
    // Reports: the page sends the finished report HTML; we print it to PDF here (see electron/report-pdf.ts)
    const ownFrame = (event: { senderFrame: { url: string } | null }): void => { if (!event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`)) throw new Error('مرفوض'); };
    const reportArgs = (html: unknown, name: unknown): { html: string; name: string } => {
      if (typeof html !== 'string' || html.length === 0 || html.length > MAX_REPORT_HTML) throw new Error('بيانات التقرير غير صالحة');
      if (typeof name !== 'string' || name.length > 200) throw new Error('اسم الملف غير صالح');
      return { html, name: safeFileName(name, 'تقرير') };
    };
    /** Save as PDF: asks where to save, returns the saved path (null = the owner cancelled). */
    ipcMain.handle('shop:report-save', async (event, htmlArg: unknown, nameArg: unknown) => {
      ownFrame(event);
      if (!license.hasFeature('export')) throw new Error('ميزة التصدير غير مشمولة في ترخيصك الحالي. رقِّ اشتراكك لتفعيلها بالتواصل مع الدعم.');
      const { html, name } = reportArgs(htmlArg, nameArg);
      const opts = { title: 'حفظ التقرير', defaultPath: path.join(app.getPath('documents'), `${name}.pdf`), filters: [{ name: 'PDF', extensions: ['pdf'] }] };
      const pick = mainWindow ? await dialog.showSaveDialog(mainWindow, opts) : await dialog.showSaveDialog(opts);
      if (pick.canceled || !pick.filePath) return null;
      await fs.promises.writeFile(pick.filePath, await renderReportPdf(html));
      return pick.filePath;
    });
    /** Send on WhatsApp: saves the PDF in Documents\تقارير المتخصص, puts the FILE on the clipboard (Ctrl+V in the chat attaches it; if that
     *  is not possible the folder opens with the file selected) and opens WhatsApp with the short message. The number is optional. */
    ipcMain.handle('shop:report-whatsapp', async (event, htmlArg: unknown, nameArg: unknown, phone: unknown, text: unknown) => {
      ownFrame(event);
      if (!license.hasFeature('whatsapp')) throw new Error('ميزة واتساب غير مشمولة في ترخيصك الحالي. رقِّ اشتراكك لتفعيلها بالتواصل مع الدعم.');
      if (!license.hasFeature('export')) throw new Error('ميزة التصدير غير مشمولة في ترخيصك الحالي. رقِّ اشتراكك لتفعيلها بالتواصل مع الدعم.');
      const { html, name } = reportArgs(htmlArg, nameArg);
      if (phone !== null && (typeof phone !== 'string' || !/^[1-9]\d{9,14}$/.test(phone))) throw new Error('رقم هاتف غير صالح');
      if (typeof text !== 'string' || text.length > 2000) throw new Error('نص الرسالة غير صالح');
      const file = uniquePath(reportsDir(), name);
      await fs.promises.writeFile(file, await renderReportPdf(html));
      const copied = await copyFileToClipboard(file);
      if (!copied) shell.showItemInFolder(file);
      const channel = await openWhatsAppChat(typeof phone === 'string' ? phone : null, text);
      return { path: file, copied, channel };
    });
    /** Paste button: the page cannot read the clipboard itself (browser permissions are denied), so the main process hands over the plain text (capped). */
    // Device sticker (thermal label printer): list the installed printers, and print the label the page built (see electron/label-print.ts)
    const installedPrinters = async (): Promise<LabelPrinter[]> => {
      const list = mainWindow ? await mainWindow.webContents.getPrintersAsync() : [];
      return list.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!(p as unknown as { isDefault?: boolean }).isDefault }));
    };
    ipcMain.handle('shop:label-printers', async (event) => {
      ownFrame(event);
      return installedPrinters();
    });
    ipcMain.handle('shop:label-print', async (event, htmlArg: unknown, wArg: unknown, hArg: unknown, printerArg: unknown) => {
      ownFrame(event);
      if (typeof htmlArg !== 'string' || htmlArg.length === 0 || htmlArg.length > MAX_LABEL_HTML) throw new Error('بيانات الملصق غير صالحة');
      const size = validLabelSize(wArg, hArg);
      let printer: string | null = null;
      if (printerArg !== null && printerArg !== undefined && printerArg !== '') {
        if (typeof printerArg !== 'string' || printerArg.length > 260) throw new Error('اسم الطابعة غير صالح');
        // only a printer that is really installed: a saved name of a removed printer falls back to the default one
        printer = (await installedPrinters()).some((p) => p.name === printerArg) ? printerArg : null;
      }
      await printLabelHtml(htmlArg, size, printer);
    });
    // The window reports a request that failed to reach this machine's own service. It is the only way that failure
    // reaches app.log: the request never arrived, so the server logs nothing, and the log used to end without a word.
    ipcMain.handle('shop:client-log', (event, message: unknown) => {
      if (!event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`)) throw new Error('مرفوض');
      log('WARN', String(message ?? '').slice(0, 500));
    });
    ipcMain.handle('shop:clipboard-read', (event) => {
      if (!event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`)) throw new Error('مرفوض');
      return clipboard.readText().slice(0, 500);
    });
    ipcMain.handle('shop:update-check', async (event) => {
      if (!event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`)) throw new Error('مرفوض');
      return checkForUpdate();
    });
    ipcMain.handle('shop:update-download', async (event) => {
      ownFrame(event);
      return downloadUpdate((pct) => { if (!event.sender.isDestroyed()) event.sender.send('shop:update-progress', pct); });
    });
    ipcMain.handle('shop:update-ready', async (event) => {
      ownFrame(event);
      await (restoring ??= restorePendingUpdate());
      return !!lastUpdate && readyInstaller?.version === lastUpdate.version && fs.existsSync(readyInstaller.file);
    });
    ipcMain.handle('shop:update-apply', (event) => {
      ownFrame(event);
      return applyUpdate();
    });
    // the page cannot choose the address: only the one found by the last check (always on github.com/<store repo>/releases/) is opened
    ipcMain.handle('shop:update-open', async (event) => {
      if (!event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`)) throw new Error('مرفوض');
      if (lastUpdate) await shell.openExternal(lastUpdate.downloadUrl);
    });
    // Sidebar alerts → taskbar: a red number on the app's icon, and (only while the app is in the background) a Windows notification that brings the app back when clicked.
    // The page sends a count, a small PNG and two short texts; everything is checked here.
    let lastNotifyAt = 0;
    ipcMain.handle('shop:attention', (event, state: unknown) => {
      ownFrame(event);
      const win = mainWindow;
      if (!win || win.isDestroyed() || typeof state !== 'object' || state === null) return;
      const { count, badge, notify } = state as { count?: unknown; badge?: unknown; notify?: unknown };
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > 999) return;
      if (process.platform === 'win32') {
        const png = typeof badge === 'string' && badge.startsWith('data:image/png;base64,') && badge.length < 30_000 ? nativeImage.createFromDataURL(badge) : null;
        if (count > 0 && png && !png.isEmpty()) win.setOverlayIcon(png, `تنبيهات تحتاج إلى متابعة: ${count}`);
        else win.setOverlayIcon(null, '');
      }
      if (typeof notify === 'object' && notify !== null && Notification.isSupported()) {
        const { title, body, silent } = notify as { title?: unknown; body?: unknown; silent?: unknown };
        if (typeof title !== 'string' || typeof body !== 'string' || title.length > 80 || body.length > 200) return;
        const inBackground = !win.isFocused() || win.isMinimized() || !win.isVisible();
        if (!inBackground || Date.now() - lastNotifyAt < 15_000) return;
        lastNotifyAt = Date.now();
        const n = new Notification({ title, body, silent: silent === true });
        n.on('click', () => { if (win.isDestroyed()) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); });
        n.show();
        win.flashFrame(true);        // the taskbar button blinks until the app is opened
      }
    });
    ipcMain.handle('shop:website', async (event) => {
      if (!event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`)) throw new Error('مرفوض');
      await shell.openExternal(WEBSITE_URL);
    });
    createWindow(profile, license);
    mainWindow?.webContents.once('did-finish-load', () => windowIsIdle());
    booting = false;
    // a wrong clock marker heals itself as soon as the PC is online and its clock agrees with the internet (no code needed)
    let lastTrustedCheck = 0;
    const heal = () => {
      const fetchLogged = async (): Promise<number | null> => {
        const t = await fetchTrustedTime();
        log('INFO', `clock check: PC ${new Date().toISOString()} vs internet ${t === null ? 'unavailable' : new Date(t).toISOString()}`);
        return t;
      };
      if (license.status().state === 'clock') {
        void license.recoverClock(fetchLogged)
          .then((ok) => { if (ok) log('INFO', 'clock check: clock confirmed by the internet, markers re-sealed'); }).catch(() => undefined);
        return;
      }
      // Opportunistic only (startup, then at most hourly): if the internet says the real time is well ahead of this
      // PC, the clock was set back and the app goes view-only. Offline changes nothing; online is never required.
      if (Date.now() - lastTrustedCheck < 3_600_000) return;
      lastTrustedCheck = Date.now();
      void license.checkTrustedTime(fetchLogged)
        .then((ahead) => { if (ahead) log('WARN', 'clock check: internet time is well ahead of this PC, view-only until the clock is corrected'); })
        .catch(() => undefined);
    };
    heal();
    mainWindow?.on('focus', () => { license.refresh(); pushSyncState?.(); heal(); });
    setInterval(() => { license.refresh(); pushSyncState?.(); heal(); }, 3_600_000).unref();   // keeps the clock marker fresh; expiry itself is re-evaluated on every request
  }).catch((e) => fatal('خطأ غير متوقع أثناء التشغيل.', e));

  app.on('window-all-closed', () => { if (!booting) app.quit(); });
  app.on('will-quit', () => {
    try { syncRef?.stopAutoRun(); } catch { /* ignore */ }
    try { server?.close(); } catch { /* ignore */ }
    try { database?.db.pragma('wal_checkpoint(TRUNCATE)'); database?.close(); } catch { /* ignore */ }
  });
}
