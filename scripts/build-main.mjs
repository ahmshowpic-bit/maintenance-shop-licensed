// Bundles electron/main.ts + preload.ts (and the whole backend) into out/*.cjs and copies the SQL migrations next to them.
//
// Hardening step (after esbuild, before anything else touches out/): the three Node-context bundles
// (main.cjs, preload.cjs, activation-preload.cjs) are obfuscated with javascript-obfuscator. This is
// deterrence against casual/manual tampering of the packaged app, not a cryptographic guarantee — see
// docs/HARDENING.md. frontend/dist (the renderer, loaded under a strict CSP with no 'unsafe-eval') is
// deliberately left to Vite's normal minification only; none of the license logic lives there anyway.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import JavaScriptObfuscator from 'javascript-obfuscator';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
// runtime dependencies stay as real node_modules (native sqlite must not be bundled); electron-builder ships them
const external = ['electron', ...Object.keys(pkg.dependencies ?? {})];

// Google Drive backup: the Desktop OAuth client SECRET is added here, at build time, and is never committed.
// Source: env GOOGLE_OAUTH_CLIENT_SECRET (GitHub Actions secret, mapped in the workflow), else the git-ignored electron/google-oauth.local.json.
let googleSecret = (process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? '').trim();
if (!googleSecret && fs.existsSync('electron/google-oauth.local.json')) {
  try { googleSecret = String(JSON.parse(fs.readFileSync('electron/google-oauth.local.json', 'utf8')).clientSecret ?? '').trim(); } catch { /* ignore */ }
}
console.log(googleSecret ? `google oauth secret: included (${googleSecret.length} chars)` : '::warning::google oauth secret: MISSING, Drive backup will report no_secret');

// Catch the classic paste mistake BEFORE bundling: the Client ID in the secret slot can never work, and shipping
// that build costs a whole release cycle (this exact bug shipped once). The value itself is never printed, only its shape.
if (googleSecret) {
  const looksLikeClientId = googleSecret.endsWith('.apps.googleusercontent.com');
  const shapeProblems = [];
  if (!googleSecret.startsWith('GOCSPX-')) shapeProblems.push("does not start with 'GOCSPX-'");
  if (googleSecret.length < 30 || googleSecret.length > 45) shapeProblems.push(`is ${googleSecret.length} chars (a Google client secret is about 35)`);
  if (looksLikeClientId || shapeProblems.length) {
    console.log(`::warning::google oauth secret: suspicious shape - ${[...(looksLikeClientId ? ['looks like a CLIENT ID (ends with .apps.googleusercontent.com)'] : []), ...shapeProblems].join('; ')}`);
  }
  if (looksLikeClientId) {
    console.error('::error::google oauth secret: GOOGLE_OAUTH_CLIENT_SECRET holds the CLIENT ID, not the client secret. Copy the SECRET (starts with GOCSPX-) from Google Cloud Console and rebuild. Build stopped: this build could never connect Drive.');
    process.exit(1);
  }
}

fs.rmSync('out', { recursive: true, force: true });
await build({
  // backup-worker is the packing thread and sync-worker is the sync engine: both run beside the main process so neither a
  // copy nor an exchange can freeze a screen. sync-child is the same engine as its own process, used when that thread
  // cannot start — it must never fall back to running the exchange on the API's thread. worker-path is the one rule for where each of them starts from, built as its
  // own tiny file so scripts/packaged-worker-proof.cjs checks the packaged app against the app's own rule.
  entryPoints: { main: 'electron/main.ts', preload: 'electron/preload.ts', 'activation-preload': 'electron/activation-preload.ts', 'backup-worker': 'electron/backup-worker.ts', 'sync-worker': 'electron/sync-worker.ts', 'sync-child': 'electron/sync-child.ts', 'worker-path': 'electron/workerPath.ts' },
  outdir: 'out', outExtension: { '.js': '.cjs' },
  define: { __GOOGLE_OAUTH_CLIENT_SECRET__: JSON.stringify(googleSecret) },
  bundle: true, platform: 'node', format: 'cjs', target: 'node22', sourcemap: false, external, logLevel: 'info',
});

// Obfuscate main.cjs ONLY — not the preloads. Two reasons:
//  1. All the real value (license verification, device id, DB keying, the API itself) lives in main.cjs,
//     which bundles the whole backend. The two preloads are a few lines each that just forward fixed IPC
//     calls (contextBridge.exposeInMainWorld) — there is no secret logic in them worth protecting.
//  2. In practice, obfuscating those tiny preload bundles broke them at runtime inside Electron's sandboxed
//     preload context (confirmed on a real Windows build: the activation window loaded completely blank,
//     because window.activation was never exposed). Preload scripts are tiny and run in a more restricted
//     V8 context than the main process, so transforms like control-flow flattening and dead-code injection
//     — safe and well-tested on larger files like main.cjs — produced broken output on these few-line files.
//     `node --check` only validates syntax, not runtime behavior under Electron's sandbox, which is exactly
//     the gap that let this slip through; see docs/HARDENING.md for the full note on this.
// selfDefending/debugProtection stay off regardless: they rely on eval/new Function, they make Electron's
// own crash/error reporting much harder to read, and they are known to misbehave inside some CI sandboxes
// (GitHub Actions' windows-latest runner included) in ways that are hard to diagnose remotely. Control
// flow flattening + dead code injection + an encoded string array already give real deterrence on main.cjs.
const OBFUSCATED_FILES = ['main.cjs'];   // main only; the tiny preloads must stay un-obfuscated (see note above)
const obfuscatorOptions = {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.75,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.4,
  stringArray: true,
  stringArrayEncoding: ['base64'],
  stringArrayThreshold: 0.75,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,       // must stay false: esbuild's CJS output relies on the real names
                              // `exports`/`module`/`require` (e.g. `Object.defineProperty(exports, ...)`);
                              // renaming globals here breaks CommonJS interop and Node would fail to load the file.
  selfDefending: false,       // relies on eval/new Function; also fights source maps/crash reports for no real gain here
  debugProtection: false,     // same reasoning: anti-debugging theater that breaks diagnosability more than it stops anyone
  disableConsoleOutput: false, // keep our own log() calls (electron/main.ts writes to app.log) working normally
  target: 'node',
};

for (const file of OBFUSCATED_FILES) {
  const full = path.join('out', file);
  const source = fs.readFileSync(full, 'utf8');
  const obfuscated = JavaScriptObfuscator.obfuscate(source, obfuscatorOptions).getObfuscatedCode();
  fs.writeFileSync(full, obfuscated);
  console.log(`obfuscated -> ${full}`);
}

fs.cpSync('backend/src/migrations', 'out/migrations', { recursive: true });
fs.copyFileSync('electron/activation.html', 'out/activation.html');
console.log('main process built -> out/');
